//! Markdown to the editor's document. The Rust version of `packages/core/src/markdown/parse.ts`:
//! change both together, and run `pnpm engine:parity` to see that they still agree.

use crate::js::{find_ci, is_space, is_word, strip_prefix_ci, strip_suffix_ci, trim};
use crate::nesting::{Nesting, TooDeep};
use crate::node::{Mark, Node};
use crate::reader::read;
use crate::reader::tree::{self as md, Align, DirectiveKind, Node as Md, Span};
use crate::sized_image;
use crate::{attributes, autolinks};
use serde_json::{Value, json};
use std::ops::Range;
use std::rc::Rc;

pub const CALLOUT_KINDS: [&str; 5] = ["note", "tip", "important", "warning", "caution"];

/// What a Markdown file says.
#[derive(Clone, Debug, PartialEq)]
pub struct Parsed {
    /// The YAML between the `---` fences, without the fences.
    pub frontmatter: Option<String>,
    pub doc: Node,
    /// The source with every line ending as `\n`: what `ranges` count in.
    pub normalised: String,
    /// Where each top-level block came from, in bytes; `None` when it has no text of its own.
    pub ranges: Vec<Option<Range<usize>>>,
}

/// Read a Markdown document.
pub fn parse(source: &str) -> Result<Parsed, TooDeep> {
    let normalised = normalise(source);
    let nesting = Rc::default();
    let mut children = tree(&normalised, &nesting);
    nesting.check()?;
    let mut frontmatter = None;
    children.retain(|child| match child {
        Md::Yaml(yaml) => {
            frontmatter = Some(yaml.value.clone());
            false
        }
        _ => true,
    });
    let mut ranges = Vec::new();
    let mut blocks =
        Reader { source: &normalised, nesting: &nesting }.blocks(&children, Some(&mut ranges));
    nesting.check()?;
    if blocks.is_empty() {
        blocks.push(Node::new("paragraph"));
        ranges.push(None);
    }
    Ok(Parsed { frontmatter, doc: Node::new("doc").content(blocks), normalised, ranges })
}

/// Every line ending as `\n`.
pub fn normalise(source: &str) -> String {
    if source.contains('\r') {
        source.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        source.into()
    }
}

fn tree(source: &str, nesting: &Rc<Nesting>) -> Vec<Md> {
    let mut nodes = read(source, nesting);
    autolinks::link_addresses(&mut nodes);
    nodes
}

fn range(node: &Md) -> Range<usize> {
    let Span { start, end } = node.span();
    start..end
}

struct Reader<'a> {
    source: &'a str,
    nesting: &'a Rc<Nesting>,
}

impl Reader<'_> {
    /// The exact source of a node, to keep what the editor does not model.
    fn slice(&self, node: &Md) -> &str {
        &self.source[range(node)]
    }

    /// The source of a block with its container's prefix (`> ` of a quote, the indent of a list
    /// item) taken off every line after the first, so writing it back inside the same container
    /// does not add the prefix twice.
    fn block_source(&self, node: &Md) -> String {
        let text = self.slice(node);
        let start = range(node).start;
        let line_start = self.source[..start].rfind('\n').map_or(0, |at| at + 1);
        let prefix = &self.source[line_start..start];
        if prefix.is_empty() || !text.contains('\n') {
            return text.into();
        }
        let loose = prefix.trim_end_matches([' ', '\t']);
        let lines = text.split('\n').enumerate().map(|(index, line)| {
            if index == 0 {
                return line;
            }
            line.strip_prefix(prefix)
                .or_else(|| if loose.is_empty() { None } else { line.strip_prefix(loose) })
                .unwrap_or(line)
        });
        lines.collect::<Vec<_>>().join("\n")
    }

    fn raw(&self, node: &Md) -> Node {
        let source = self.block_source(node);
        Node::new("rawBlock").attrs(json!({ "source": source, "format": "markdown" }))
    }

    /// Blocks for `children`; with `ranges`, also where each block came from.
    fn blocks(
        &self,
        children: &[Md],
        mut ranges: Option<&mut Vec<Option<Range<usize>>>>,
    ) -> Vec<Node> {
        let mut result = Vec::new();
        let mut index = 0;
        let mut last_end = 0;
        while index < children.len() {
            let child = &children[index];
            let mut end = index;
            let made = match child {
                Md::Html(html) => match self.details_group(children, index, &html.value) {
                    Some((node, last)) => {
                        end = last;
                        node
                    }
                    None => self.html_block(&html.value),
                },
                _ => self.block(child),
            };
            result.push(made);
            if let Some(ranges) = ranges.as_deref_mut() {
                let mut start = range(child).start;
                // An underlined heading right under a link definition is said to start at the
                // definition.
                if start < last_end {
                    let rest = &self.source[last_end..];
                    start = last_end + rest.len() - rest.trim_start_matches('\n').len();
                }
                last_end = range(&children[end]).end;
                ranges.push(Some(start..last_end));
            }
            index = end + 1;
        }
        result
    }

    /// `<details>` written the way git hosts show it spans several siblings: an HTML block that opens
    /// it with its `<summary>`, ordinary blocks, then an HTML block that closes it. Gives the toggle
    /// and the index of the block that closes it.
    fn details_group(&self, children: &[Md], start: usize, open: &str) -> Option<(Node, usize)> {
        let (is_open, rest) = details_open(trim(open))?;
        let summary = match strip_prefix_ci(rest, "<summary>") {
            Some(rest) => strip_suffix_ci(rest, "</summary>")?,
            None if rest.is_empty() => "",
            None => return None,
        };
        let mut depth = 1;
        for (index, child) in children.iter().enumerate().skip(start + 1) {
            let Md::Html(html) = child else { continue };
            let value = trim(&html.value);
            let opens = strip_prefix_ci(value, "<details")
                .and_then(|rest| rest.chars().next())
                .is_some_and(|char| char == '>' || is_space(char));
            if opens && strip_suffix_ci(value, "</details>").is_none() {
                depth += 1;
            } else if value.eq_ignore_ascii_case("</details>") {
                depth -= 1;
                if depth == 0 {
                    let summary = plain_summary(summary)?;
                    let inner =
                        self.nesting.deeper(|| self.blocks(&children[start + 1..index], None));
                    return Some((details(is_open, summary, inner), index));
                }
            }
        }
        None
    }

    /// Children of a container that must hold at least one block.
    fn block_content(&self, children: &[Md]) -> Vec<Node> {
        or_paragraph(self.blocks(children, None))
    }

    fn block(&self, node: &Md) -> Node {
        match node {
            Md::Paragraph(paragraph) => self.paragraph(&paragraph.children),
            Md::Heading(heading) => Node::new("heading")
                .attrs(json!({ "level": heading.depth }))
                .content(self.inlines(&heading.children, &[])),
            Md::ThematicBreak(_) => Node::new("horizontalRule"),
            Md::Blockquote(quote) => self.blockquote(&quote.children),
            Md::Code(code) => code_block(code),
            Md::Math(math) => Node::new("blockMath").attrs(json!({ "latex": math.value })),
            Md::List(list) => self.list(list),
            Md::Table(table) => self.table(table),
            Md::Html(html) => self.html_block(&html.value),
            Md::Footnote(note) => Node::new("footnoteDef")
                .attrs(json!({ "label": note.label }))
                .content(self.block_content(&note.children)),
            Md::Directive(directive) if directive.kind == DirectiveKind::Container => {
                container(directive).unwrap_or_else(|| self.raw(node))
            }
            // A definition, a leaf directive, or anything else the editor does not model.
            _ => self.raw(node),
        }
    }

    /// `<details><summary>Title</summary> … </details>` written as one HTML block.
    fn details_block(&self, html: &str) -> Option<Node> {
        let (open, rest) = details_open(trim(html))?;
        let rest = strip_prefix_ci(rest, "<summary>")?;
        let end = find_ci(rest, "</summary>")?;
        let body = strip_suffix_ci(&rest[end + "</summary>".len()..], "</details>")?;
        let summary = plain_summary(&rest[..end])?;
        let source = trim(body);
        // A file of its own, but for the frontmatter.
        let inner = self.nesting.deeper(|| {
            let reader = Reader { source, ..*self };
            reader.blocks(&tree(source, self.nesting), None)
        });
        Some(details(open, summary, inner))
    }

    fn html_block(&self, html: &str) -> Node {
        self.details_block(html).or_else(|| sized_image::parse(html)).unwrap_or_else(|| {
            Node::new("rawBlock").attrs(json!({ "source": html, "format": "html" }))
        })
    }

    fn paragraph(&self, children: &[Md]) -> Node {
        // A paragraph holding only an image becomes a block image, the common Markdown pattern.
        if let [Md::Image(image)] = children {
            return Node::new("image")
                .attrs(json!({ "src": image.url, "alt": image.alt, "title": image.title }));
        }
        Node::new("paragraph").content(self.inlines(children, &[]))
    }

    fn blockquote(&self, children: &[Md]) -> Node {
        if let [Md::Paragraph(first), rest @ ..] = children
            && let [Md::Text(lead), after @ ..] = first.children.as_slice()
            && let Some((kind, text)) = callout(&lead.value)
        {
            let mut lines = Vec::new();
            if !text.is_empty() {
                lines.push(Md::Text(md::Text { value: text.into(), span: Span::default() }));
            }
            lines.extend_from_slice(after);
            let mut blocks = Vec::new();
            if !lines.is_empty() {
                blocks.push(Md::Paragraph(md::Parent { children: lines, span: first.span }));
            }
            blocks.extend_from_slice(rest);
            return Node::new("callout")
                .attrs(json!({ "kind": kind }))
                .content(self.block_content(&blocks));
        }
        Node::new("blockquote").content(self.block_content(children))
    }

    fn list(&self, list: &md::List) -> Node {
        let items = || list.items.iter();
        let spread = list.spread || items().any(|item| item.spread);
        let start = list.start.unwrap_or(1);
        if items().any(|item| item.checked.is_some()) {
            let content = items().map(|item| {
                let checked = item.checked.unwrap_or(false);
                Node::new("taskItem")
                    .attrs(json!({ "checked": checked, "plain": item.checked.is_none() }))
                    .content(self.item_content(item))
            });
            return Node::new("taskList")
                .attrs(json!({ "spread": spread, "ordered": list.ordered, "start": start }))
                .content(content.collect());
        }
        let content =
            items().map(|item| Node::new("listItem").content(self.item_content(item))).collect();
        if list.ordered {
            return Node::new("orderedList")
                .attrs(json!({ "start": start, "spread": spread }))
                .content(content);
        }
        Node::new("bulletList").attrs(json!({ "spread": spread })).content(content)
    }

    /// A list item must start with a paragraph in the editor.
    fn item_content(&self, item: &md::ListItem) -> Vec<Node> {
        let mut content = self.blocks(&item.children, None);
        if content.first().is_none_or(|first| first.kind != "paragraph") {
            content.insert(0, Node::new("paragraph"));
        }
        content
    }

    fn table(&self, table: &md::Table) -> Node {
        let rows = table.rows.iter().enumerate().map(|(index, row)| {
            let kind = if index == 0 { "tableHeader" } else { "tableCell" };
            let cells = row.iter().enumerate().map(|(column, cell)| {
                let align = match table.align.get(column) {
                    Some(Some(Align::Left)) => json!("left"),
                    Some(Some(Align::Right)) => json!("right"),
                    Some(Some(Align::Center)) => json!("center"),
                    Some(None) | None => Value::Null,
                };
                Node::new(kind).attrs(json!({ "align": align })).content(self.cell(cell))
            });
            Node::new("tableRow").content(cells.collect())
        });
        Node::new("table").content(rows.collect())
    }

    /// A cell holds one line of text; `<br>` inside it starts a new paragraph.
    fn cell(&self, children: &[Md]) -> Vec<Node> {
        children
            .split(|child| matches!(child, Md::Html(html) if is_br(&html.value)))
            .map(|group| Node::new("paragraph").content(self.inlines(group, &[])))
            .collect()
    }

    fn inlines(&self, children: &[Md], marks: &[Mark]) -> Vec<Node> {
        let mut out = Inlines::default();
        // Pair `<mark>`…`</mark>` into the highlight mark.
        let mut highlight = false;
        for child in children {
            let mut now = marks.to_vec();
            if highlight {
                now.push(Mark::new("highlight"));
            }
            let nested = |children: &[Md], mark: Mark| {
                let mut marks = now.clone();
                marks.push(mark);
                self.inlines(children, &marks)
            };
            let raw = || {
                Node::new("rawInline")
                    .attrs(json!({ "source": self.slice(child), "format": "markdown" }))
                    .marks(&now)
            };
            match child {
                Md::Text(text) => out.text(&text.value, &now),
                Md::Strong(strong) => out.all(nested(&strong.children, Mark::new("bold"))),
                Md::Emphasis(emphasis) => {
                    out.all(nested(&emphasis.children, Mark::new("italic")));
                }
                Md::Delete(delete) => out.all(nested(&delete.children, Mark::new("strike"))),
                Md::InlineCode(code) => {
                    now.push(Mark::new("code"));
                    out.text(&code.value, &now);
                }
                Md::Link(link) => {
                    let attrs = json!({ "href": link.url, "title": link.title });
                    let mark = Mark { kind: "link".into(), attrs: attrs.as_object().cloned() };
                    out.all(nested(&link.children, mark));
                }
                Md::Break(_) => out.push(Node::new("hardBreak").marks(&now)),
                Md::FootnoteReference(note) => {
                    out.push(
                        Node::new("footnoteRef").attrs(json!({ "label": note.label })).marks(&now),
                    );
                }
                Md::Html(html) => {
                    let value = trim(&html.value);
                    if value.eq_ignore_ascii_case("<mark>") {
                        highlight = true;
                    } else if value.eq_ignore_ascii_case("</mark>") {
                        highlight = false;
                    } else if is_br(value) {
                        out.push(Node::new("hardBreak").marks(&now));
                    } else {
                        out.push(
                            Node::new("rawInline")
                                .attrs(json!({ "source": html.value, "format": "html" }))
                                .marks(&now),
                        );
                    }
                }
                Md::InlineMath(math) => {
                    out.push(
                        Node::new("inlineMath").attrs(json!({ "latex": math.value })).marks(&now),
                    );
                }
                // `:name` in prose is almost always ordinary text ("note:this"), so it stays text. One
                // with a label or attributes is real directive syntax: kept exactly, unescaped.
                Md::Directive(_) if is_plain_name(self.slice(child)) => {
                    out.text(self.slice(child), &now);
                }
                // Images in text, and references: kept as written, with the marks around them.
                _ => out.push(raw()),
            }
        }
        out.0
    }
}

/// Inline content, with text joined to text that has the same marks.
#[derive(Default)]
struct Inlines(Vec<Node>);

impl Inlines {
    fn push(&mut self, node: Node) {
        if node.kind == "text"
            && let Some(last) = self.0.last_mut()
            && last.kind == "text"
            && last.marks == node.marks
        {
            let more = node.text.unwrap_or_default();
            last.text.get_or_insert_default().push_str(&more);
        } else {
            self.0.push(node);
        }
    }

    fn all(&mut self, nodes: Vec<Node>) {
        nodes.into_iter().for_each(|node| self.push(node));
    }

    fn text(&mut self, value: &str, marks: &[Mark]) {
        if !value.is_empty() {
            self.push(Node::with_text(value).marks(marks));
        }
    }
}

fn or_paragraph(blocks: Vec<Node>) -> Vec<Node> {
    if blocks.is_empty() { vec![Node::new("paragraph")] } else { blocks }
}

fn is_br(value: &str) -> bool {
    strip_prefix_ci(trim(value), "<br").is_some_and(|rest| {
        let rest = rest.trim_start_matches(is_space);
        rest == ">" || rest == "/>"
    })
}

fn is_plain_name(source: &str) -> bool {
    source
        .strip_prefix(':')
        .is_some_and(|name| !name.is_empty() && name.bytes().all(|b| is_word(b) || b == b'-'))
}

/// `[!NOTE]` on the first line of a quote: the kind, and the text after that line.
fn callout(text: &str) -> Option<(String, &str)> {
    let (name, rest) = text.strip_prefix("[!")?.split_once(']')?;
    let kind = name.to_ascii_lowercase();
    if !CALLOUT_KINDS.contains(&kind.as_str()) {
        return None;
    }
    let rest = rest.trim_start_matches([' ', '\t']);
    if rest.is_empty() { Some((kind, "")) } else { Some((kind, rest.strip_prefix('\n')?)) }
}

fn code_block(code: &md::Code) -> Node {
    if code.lang.as_deref() == Some("math") {
        return Node::new("blockMath").attrs(json!({ "latex": code.value }));
    }
    let info = [&code.lang, &code.meta];
    let info: Vec<_> = info.into_iter().flatten().filter(|part| !part.is_empty()).collect();
    let language = match info.as_slice() {
        [] => Value::Null,
        [lang] => json!(lang),
        [lang, meta, ..] => json!(format!("{lang} {meta}")),
    };
    let content =
        if code.value.is_empty() { vec![] } else { vec![Node::with_text(code.value.as_str())] };
    Node::new("codeBlock").attrs(json!({ "language": language })).content(content)
}

/// `<details>` and whether it is open, with what follows the tag and its whitespace.
fn details_open(html: &str) -> Option<(bool, &str)> {
    let rest = strip_prefix_ci(html, "<details")?;
    let inside = rest.trim_start_matches(is_space);
    let open = if inside.len() < rest.len() { strip_prefix_ci(inside, "open") } else { None };
    let end = open.unwrap_or(inside).trim_start_matches(is_space).strip_prefix('>')?;
    Some((open.is_some(), end.trim_start_matches(is_space)))
}

fn details(open: bool, summary: String, inner: Vec<Node>) -> Node {
    let summary = if summary.is_empty() { vec![] } else { vec![Node::with_text(summary)] };
    Node::new("details").attrs(json!({ "open": open })).content(vec![
        Node::new("detailsSummary").content(summary),
        Node::new("detailsContent").content(or_paragraph(inner)),
    ])
}

/// A `<summary>` the toggle can hold as plain text, or `None` when it carries markup or entities
/// beyond the basic five; then the HTML is kept exactly as written instead.
fn plain_summary(html: &str) -> Option<String> {
    const BASIC: [(&str, &str); 5] =
        [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&")];
    let text = trim(html);
    let known = |at: usize| BASIC.iter().any(|(entity, _)| text[at..].starts_with(entity));
    if text.contains('<') || text.match_indices('&').any(|(at, _)| !known(at)) {
        return None;
    }
    Some(BASIC.iter().fold(text.to_string(), |text, (entity, char)| text.replace(entity, char)))
}

/// The editor's block for a container directive. `None` for a directive it does not know, or one that
/// says more than the block can hold (a caption, a second fence): kept as raw Markdown.
fn container(directive: &md::Directive) -> Option<Node> {
    let attributes = directive.attributes.as_deref().map(attributes::parse).unwrap_or_default();
    let known: &[&str] = match directive.name.as_str() {
        "diagram" => &["id"],
        "chart" => {
            &["type", "src", "x", "y", "title", "subtitle", "highlight", "notes", "lines", "zones"]
        }
        "embed" => &["src", "kind", "view", "height", "title"],
        _ => return None,
    };
    if !attributes.iter().all(|(name, _)| known.contains(&name.as_str())) {
        return None;
    }
    let get = |name: &str| {
        attributes.iter().find(|(other, _)| other == name).map_or("", |(_, value)| value.as_str())
    };
    if directive.name == "diagram" {
        let [Md::Paragraph(paragraph)] = directive.children.as_slice() else { return None };
        let [Md::Image(image)] = paragraph.children.as_slice() else { return None };
        let attrs = json!({ "id": get("id"), "alt": image.alt, "src": image.url });
        return Some(Node::new("diagram").attrs(attrs));
    }

    let is_chart = directive.name == "chart";
    // A part of another file has nothing in it.
    let is_part = !is_chart && !get("kind").is_empty();
    let text = match directive.children.as_slice() {
        [] => "",
        [Md::Code(code)]
            if !is_part
                && code.lang.as_deref() == Some(if is_chart { "csv" } else { "html" })
                && code.meta.as_deref().unwrap_or("").is_empty() =>
        {
            &code.value
        }
        _ => return None,
    };
    if is_chart {
        let kind = Some(get("type")).filter(|kind| !kind.is_empty()).unwrap_or("bar");
        return Some(Node::new("chart").attrs(json!({
            "kind": kind,
            "src": get("src"),
            "data": text,
            "x": get("x"),
            "y": get("y"),
            "title": get("title"),
            "subtitle": get("subtitle"),
            "highlight": get("highlight"),
            "notes": get("notes"),
            "lines": get("lines"),
            "zones": get("zones"),
        })));
    }
    Some(Node::new("embed").attrs(json!({
        "src": get("src"),
        "html": text,
        "height": leading_int(get("height")).unwrap_or(360),
        "title": get("title"),
        "kind": get("kind"),
        "view": get("view"),
    })))
}

/// `Number.parseInt(value, 10)`.
fn leading_int(value: &str) -> Option<i64> {
    let value = value.trim_start_matches(is_space);
    let (sign, digits) = match value.strip_prefix('-') {
        Some(rest) => (-1, rest),
        None => (1, value.strip_prefix('+').unwrap_or(value)),
    };
    let end = digits.bytes().take_while(u8::is_ascii_digit).count();
    digits[..end].parse::<i64>().ok().map(|number| sign * number)
}
