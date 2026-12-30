//! The editor's document to Markdown. The Rust version of `packages/core/src/markdown/serialize.ts`:
//! change both together, and run `pnpm engine:parity` to see that they still agree.

use crate::js::{to_number, trim};
use crate::node::{Mark, Node, to_text};
use crate::sized_image;
use crate::writer::tree::{Align, Block, Inline, Item, List};
use crate::writer::write;
use serde_json::Value;

/// How to write open suggestions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Suggestions {
    /// The text as it was before any suggestion: insertions left out, deletions kept. This is what
    /// the file on disk holds.
    #[default]
    Original,
    /// The text as if every suggestion were accepted.
    Accepted,
}

/// Write a document as Markdown.
pub fn serialize(content: &[Node], frontmatter: Option<&str>, suggestions: Suggestions) -> String {
    let writer = Writer { suggestions };
    let mut blocks = Vec::new();
    blocks.extend(frontmatter.map(|value| Block::Yaml(value.into())));
    blocks.extend(writer.blocks(content));
    let out = write(&blocks);
    // An empty document is an empty file, not a lone newline.
    if frontmatter.is_none() && trim(&out).is_empty() { String::new() } else { out }
}

const INLINE_LEAVES: [&str; 5] = ["text", "hardBreak", "footnoteRef", "inlineMath", "rawInline"];
const BLOCK_ATOMS: [&str; 8] =
    ["codeBlock", "horizontalRule", "image", "blockMath", "diagram", "chart", "embed", "rawBlock"];
/// From the outside in.
const MARK_ORDER: [&str; 6] = ["link", "bold", "italic", "strike", "highlight", "code"];

struct Writer {
    suggestions: Suggestions,
}

impl Writer {
    /// Whether a run of inline content is left out.
    fn is_hidden(&self, node: &Node) -> bool {
        let hides = match self.suggestions {
            Suggestions::Original => "suggestionInsert",
            Suggestions::Accepted => "suggestionDelete",
        };
        node.marks.iter().any(|mark| mark.kind == hides)
    }

    /// Whether a block that a suggestion adds or removes is left out.
    fn is_block_hidden_itself(&self, node: &Node) -> bool {
        let hides = match self.suggestions {
            Suggestions::Original => "insert",
            Suggestions::Accepted => "delete",
        };
        node.attr("suggestion")
            .and_then(|suggestion| suggestion.get("kind"))
            .is_some_and(|kind| kind == hides)
    }

    /// Whether a block is only a suggestion: all of its text, and every block without text in it, is
    /// left out.
    fn is_block_hidden(&self, node: &Node) -> bool {
        self.is_block_hidden_itself(node) || self.is_all_hidden(node) == Some(true)
    }

    /// Whether all that `node` shows is left out; `None` when it shows nothing.
    fn is_all_hidden(&self, node: &Node) -> Option<bool> {
        if node.attr("suggestion").is_some() {
            return Some(self.is_block_hidden_itself(node));
        }
        if INLINE_LEAVES.contains(&&*node.kind) {
            return Some(self.is_hidden(node));
        }
        if node.content.is_empty() && BLOCK_ATOMS.contains(&&*node.kind) {
            return Some(false);
        }
        let parts = node.content.iter().filter_map(|child| self.is_all_hidden(child));
        parts.reduce(|all, part| all && part)
    }

    /// The text of a node, without what is left out.
    fn visible_text(&self, node: &Node) -> String {
        match &*node.kind {
            "text" | "hardBreak" if self.is_hidden(node) => String::new(),
            "text" => node.text.clone().unwrap_or_default(),
            "hardBreak" => "\n".into(),
            _ => node.content.iter().map(|child| self.visible_text(child)).collect(),
        }
    }

    fn blocks(&self, nodes: &[Node]) -> Vec<Block> {
        let shown = nodes.iter().filter(|node| !self.is_block_hidden(node));
        shown.flat_map(|node| self.block(node)).collect()
    }

    fn block(&self, node: &Node) -> Vec<Block> {
        let text = |name| node.attr_text(name);
        let block = match &*node.kind {
            "paragraph" => Block::Paragraph(self.inlines(&node.content)),
            "heading" => {
                let level = node.attr("level").map_or(1.0, to_number);
                // Half a level up, as `Math.round` does.
                let level = (level + 0.5).floor();
                let level = if level.is_nan() || level == 0.0 { 1.0 } else { level };
                let depth = level.clamp(1.0, 6.0) as usize;
                Block::Heading { depth, children: self.inlines(&node.content) }
            }
            "horizontalRule" => Block::ThematicBreak,
            "blockquote" => Block::Blockquote(self.blocks(&node.content)),
            "callout" => Block::Callout {
                kind: node.attr("kind").map_or_else(|| "note".into(), to_text),
                children: self.blocks(&node.content),
            },
            "codeBlock" => {
                let language = node.attr("language").and_then(Value::as_str).unwrap_or("");
                let (lang, meta) = language.split_once(' ').unwrap_or((language, ""));
                Block::Code { lang: lang.into(), meta: meta.into(), value: self.visible_text(node) }
            }
            "blockMath" => Block::Math(text("latex")),
            "image" => match sized_image::write(node) {
                Some(html) => Block::Html(html),
                None => Block::Paragraph(vec![Inline::Image {
                    url: text("src"),
                    title: text("title"),
                    alt: text("alt"),
                }]),
            },
            "bulletList" | "orderedList" | "taskList" => Block::List(self.list(node)),
            "table" => self.table(node),
            "details" => return self.details(node),
            "footnoteDef" => {
                Block::Footnote { label: label(node), children: self.blocks(&node.content) }
            }
            "diagram" => {
                let image =
                    Inline::Image { url: text("src"), title: String::new(), alt: text("alt") };
                Block::Directive {
                    name: "diagram",
                    attributes: vec![("id", text("id"))],
                    children: vec![Block::Paragraph(vec![image])],
                }
            }
            "chart" => data_block(
                "chart",
                vec![
                    ("type", text("kind")),
                    ("src", text("src")),
                    ("x", text("x")),
                    ("y", text("y")),
                    ("title", text("title")),
                    ("subtitle", text("subtitle")),
                    ("highlight", text("highlight")),
                    ("notes", text("notes")),
                    ("lines", text("lines")),
                    ("zones", text("zones")),
                ],
                "csv",
                &text("data"),
            ),
            "embed" => {
                let height = node.attr("height").filter(|height| to_number(height) != 360.0);
                data_block(
                    "embed",
                    vec![
                        ("src", text("src")),
                        ("kind", text("kind")),
                        ("view", text("view")),
                        ("height", height.map(to_text).unwrap_or_default()),
                        ("title", text("title")),
                    ],
                    "html",
                    &text("html"),
                )
            }
            "rawBlock" => Block::Html(text("source")),
            // An unknown node never silently disappears: keep its text.
            _ => Block::Paragraph(vec![Inline::Text(self.visible_text(node))]),
        };
        vec![block]
    }

    fn list(&self, node: &Node) -> List {
        let is_task = node.kind == "taskList";
        let items = node.content.iter().filter(|item| !self.is_block_hidden(item)).map(|item| {
            // The schema needs a paragraph first; one added for an item that starts with another
            // block (an image, a code fence) is empty and is not written.
            let content = match item.content.as_slice() {
                [first, rest @ ..]
                    if first.kind == "paragraph"
                        && first.content.is_empty()
                        && !rest.is_empty() =>
                {
                    rest
                }
                content => content,
            };
            Item {
                checked: (is_task && !item.attr_true("plain")).then(|| item.attr_true("checked")),
                children: self.blocks(content),
            }
        });
        let is_ordered = node.kind == "orderedList" || (is_task && node.attr_true("ordered"));
        List {
            start: is_ordered.then(|| node.attr("start").map_or(1.0, to_number)),
            spread: node.attr_true("spread"),
            items: items.collect(),
        }
    }

    fn table(&self, node: &Node) -> Block {
        let rows = &node.content;
        let align = rows.first().map_or(&[][..], |row| &row.content).iter().map(|cell| match cell
            .attr("align")?
            .as_str()?
        {
            "left" => Some(Align::Left),
            "right" => Some(Align::Right),
            "center" => Some(Align::Center),
            _ => None,
        });
        let shown = rows
            .iter()
            .enumerate()
            .filter(|(index, row)| *index == 0 || !self.is_block_hidden(row));
        Block::Table {
            align: align.collect(),
            rows: shown
                .map(|(_, row)| row.content.iter().map(|cell| self.cell(cell)).collect())
                .collect(),
        }
    }

    fn cell(&self, cell: &Node) -> Vec<Inline> {
        let mut out = Vec::new();
        for (index, block) in cell.content.iter().enumerate() {
            if index > 0 {
                out.push(Inline::Html("<br>".into()));
            }
            if matches!(&*block.kind, "paragraph" | "heading") {
                out.extend(self.inlines(&block.content));
            } else {
                out.push(Inline::Text(self.visible_text(block).replace('\n', " ")));
            }
        }
        out.iter_mut().for_each(break_as_html);
        out
    }

    fn details(&self, node: &Node) -> Vec<Block> {
        let title = node.content.first().map(|summary| self.visible_text(summary));
        let title = title.unwrap_or_default();
        let title = title.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        let open = if node.attr_true("open") { " open" } else { "" };
        let mut out = vec![Block::Html(format!("<details{open}>\n<summary>{title}</summary>"))];
        out.extend(node.content.get(1).map(|c| self.blocks(&c.content)).unwrap_or_default());
        out.push(Block::Html("</details>".into()));
        out
    }

    /// Turn a flat run of marked inline nodes into nested nodes.
    fn inlines(&self, nodes: &[Node]) -> Vec<Inline> {
        let mut items: Vec<_> = nodes
            .iter()
            .filter(|node| !self.is_hidden(node))
            .map(|node| Leaf { node, marks: node.marks.iter().collect() })
            .collect();
        // A hard break at the very end of a paragraph has no Markdown form (it reads back as a
        // backslash).
        while items.pop_if(|item| item.node.kind == "hardBreak").is_some() {}
        let mut out = nest(items);
        trim_end(&mut out);
        trim_start(&mut out);
        out
    }
}

/// Take away the spaces at the start of a line, for the same reason: a new line can begin before one.
fn trim_start(nodes: &mut Vec<Inline>) {
    while let Some(first) = nodes.first_mut() {
        let is_empty = match first {
            Inline::Text(value) => {
                let kept = value.trim_start_matches([' ', '\t']).len();
                let was_empty = value.is_empty();
                value.drain(..value.len() - kept);
                kept == 0 && !was_empty
            }
            Inline::Strong(children)
            | Inline::Emphasis(children)
            | Inline::Delete(children)
            | Inline::Link { children, .. } => {
                let was_empty = children.is_empty();
                trim_start(children);
                children.is_empty() && !was_empty
            }
            _ => false,
        };
        if !is_empty {
            return;
        }
        nodes.remove(0);
    }
}

/// Take away the spaces at the end of a line, which Markdown shows nowhere and could only keep as
/// `&#x20;`. They are there while a person is between two words.
fn trim_end(nodes: &mut Vec<Inline>) {
    while let Some(last) = nodes.last_mut() {
        let is_empty = match last {
            Inline::Text(value) => {
                let kept = value.trim_end_matches([' ', '\t']).len();
                let was_empty = value.is_empty();
                value.truncate(kept);
                kept == 0 && !was_empty
            }
            Inline::Break => true,
            Inline::Strong(children)
            | Inline::Emphasis(children)
            | Inline::Delete(children)
            | Inline::Link { children, .. } => {
                let was_empty = children.is_empty();
                trim_end(children);
                children.is_empty() && !was_empty
            }
            _ => false,
        };
        if !is_empty {
            return;
        }
        nodes.pop();
    }
}

/// An inline node, and the marks that are not written around it yet.
struct Leaf<'a> {
    node: &'a Node,
    marks: Vec<&'a Mark>,
}

impl Leaf<'_> {
    fn has(&self, mark: &Mark) -> bool {
        self.marks.iter().any(|other| other.kind == mark.kind && attrs(other) == attrs(mark))
    }
}

/// The attributes of a mark, in their order, which counts.
fn attrs(mark: &Mark) -> String {
    mark.attrs
        .as_ref()
        .filter(|attrs| !attrs.is_empty())
        .map_or_else(String::new, |attrs| serde_json::to_string(attrs).unwrap_or_default())
}

/// The mark to write around an item, without the marks of comments and suggestions: the one that goes on
/// for the most of the items after it, so that bold words that start with a link stay one run, and by a
/// fixed order among equals.
fn outer_mark<'a>(item: &Leaf<'a>, after: &[Leaf]) -> Option<&'a Mark> {
    let order = |mark: &Mark| MARK_ORDER.iter().position(|kind| *kind == mark.kind);
    let run = |mark: &Mark| after.iter().take_while(|next| next.has(mark)).count();
    item.marks.iter().copied().filter(|mark| order(mark).is_some()).min_by_key(|mark| {
        // Nothing can stand in code, so it is always the innermost.
        (mark.kind == "code", std::cmp::Reverse(run(mark)), order(mark))
    })
}

fn nest(items: Vec<Leaf>) -> Vec<Inline> {
    let mut out = Vec::new();
    let mut items = items.into_iter();
    while let Some(item) = items.next() {
        let Some(mark) = outer_mark(&item, items.as_slice()) else {
            out.push(leaf(item.node));
            continue;
        };
        // The longest run that has the same mark.
        let mut run = vec![item];
        let more = items.as_slice().iter().take_while(|next| next.has(mark)).count();
        run.extend(items.by_ref().take(more));
        for item in &mut run {
            item.marks.retain(|other| other.kind != mark.kind);
        }
        let children = nest(run);
        match &*mark.kind {
            "bold" => out.push(Inline::Strong(children)),
            "italic" => out.push(Inline::Emphasis(children)),
            "strike" => out.push(Inline::Delete(children)),
            "highlight" => {
                out.push(Inline::Html("<mark>".into()));
                out.extend(children);
                out.push(Inline::Html("</mark>".into()));
            }
            "link" => {
                let text = |name| {
                    let value = mark.attrs.as_ref().and_then(|attrs| attrs.get(name));
                    value.filter(|value| !value.is_null()).map(to_text).unwrap_or_default()
                };
                out.push(Inline::Link { url: text("href"), title: text("title"), children });
            }
            _ => out.push(Inline::Code(children.iter().map(plain_text).collect())),
        }
    }
    out
}

fn leaf(node: &Node) -> Inline {
    match &*node.kind {
        "text" => Inline::Text(node.text.clone().unwrap_or_default()),
        "hardBreak" => Inline::Break,
        "footnoteRef" => Inline::FootnoteReference(label(node)),
        "inlineMath" => Inline::Math(node.attr_text("latex")),
        "rawInline" => Inline::Html(node.attr_text("source")),
        _ => Inline::Text(text_of(node)),
    }
}

/// The text of a node, with what suggestions add and remove.
fn text_of(node: &Node) -> String {
    match &*node.kind {
        "text" => node.text.clone().unwrap_or_default(),
        "hardBreak" => "\n".into(),
        _ => node.content.iter().map(text_of).collect(),
    }
}

/// The text of what is inside code, which has no other marks.
fn plain_text(node: &Inline) -> String {
    let inner: String = node.children().iter().map(plain_text).collect();
    format!("{}{inner}", node.value())
}

/// The label of a footnote.
fn label(node: &Node) -> String {
    node.attr("label").map_or_else(|| "1".into(), to_text)
}

/// A line break in a cell cannot be a Markdown hard break, which would end the row.
fn break_as_html(node: &mut Inline) {
    match node {
        Inline::Break => *node = Inline::Html("<br>".into()),
        Inline::Strong(children)
        | Inline::Emphasis(children)
        | Inline::Delete(children)
        | Inline::Link { children, .. } => children.iter_mut().for_each(break_as_html),
        _ => {}
    }
}

/// A directive around a block of code, when there is any.
fn data_block(
    name: &'static str,
    mut attributes: Vec<(&'static str, String)>,
    lang: &str,
    data: &str,
) -> Block {
    attributes.retain(|(_, value)| !value.is_empty());
    let code = (!data.is_empty()).then(|| Block::Code {
        lang: lang.into(),
        meta: String::new(),
        value: data.trim_end_matches('\n').into(),
    });
    Block::Directive { name, attributes, children: code.into_iter().collect() }
}
