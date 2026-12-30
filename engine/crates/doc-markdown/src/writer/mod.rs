//! Writes Markdown the way the editor's JavaScript version does. This is a port of the parts of
//! `mdast-util-to-markdown` and its extensions that the editor uses (see `NOTICE.md`), in the one
//! style the editor writes: `-` bullets, `*` emphasis, fenced code.

mod phrasing;
mod safe;
mod table;
pub mod tree;

use crate::js::number_text;
use crate::reader::{HTML_BLOCKS, HTML_RAW};
use phrasing::{Marked, Part};
use safe::{Construct as C, encode_reference, join_unsafe_lines, needs_one_line, safe};
use tree::{Block, Inline, Item, List};

/// Write blocks as a file.
pub fn write(blocks: &[Block]) -> String {
    let mut out = Writer::default().flow(blocks, Parent::Other);
    if !out.is_empty() && !out.ends_with(['\n', '\r']) {
        out.push('\n');
    }
    out
}

#[derive(Default)]
struct Writer {
    stack: Vec<C>,
    /// Which child of each open block is being written.
    indexes: Vec<usize>,
    /// The marker of the list right before, which the next one must not have.
    last_bullet: Option<char>,
}

/// What decides how blocks are kept apart: only lists and their items can be tight.
#[derive(Clone, Copy)]
enum Parent<'a> {
    List { spread: bool },
    Item { spread: bool, item: &'a Item },
    Other,
}

/// What is right before and after a text.
#[derive(Clone, Copy)]
struct Around<'a> {
    before: &'a str,
    after: &'a str,
}

const LINES: Around = Around { before: "\n", after: "\n" };

/// A child of a list or of another block.
#[derive(Clone, Copy)]
enum Child<'a> {
    Block(&'a Block),
    Item(&'a Item),
}

impl Writer {
    fn within<T>(&mut self, constructs: &[C], act: impl FnOnce(&mut Self) -> T) -> T {
        let size = self.stack.len();
        self.stack.extend_from_slice(constructs);
        let result = act(self);
        self.stack.truncate(size);
        result
    }

    /// Autolinks and references do not count as text.
    fn outside_phrasing<T>(&mut self, act: impl FnOnce(&mut Self) -> T) -> T {
        let stack = self.stack.iter().copied().filter(|construct| *construct != C::Phrasing);
        let inner = stack.collect();
        let outer = std::mem::replace(&mut self.stack, inner);
        let result = act(self);
        self.stack = outer;
        result
    }

    fn safe(&self, value: &str, before: &str, after: &str) -> String {
        safe(&self.stack, value, before, after, false)
    }

    fn flow(&mut self, blocks: &[Block], parent: Parent) -> String {
        let mut out = String::new();
        self.indexes.push(0);
        for (index, block) in blocks.iter().enumerate() {
            if let Some(index_now) = self.indexes.last_mut() {
                *index_now = index;
            }
            if index > 0 {
                let is_tight =
                    is_tight(Child::Block(&blocks[index - 1]), Child::Block(block), parent);
                out.push_str(if is_tight { "\n" } else { "\n\n" });
            }
            let value = self.block(block, index, parent);
            out.push_str(&value);
            if !matches!(block, Block::List(_)) {
                self.last_bullet = None;
            }
        }
        self.indexes.pop();
        out
    }

    fn block(&mut self, block: &Block, index: usize, parent: Parent) -> String {
        match block {
            Block::Yaml(value) if value.is_empty() => "---\n---".into(),
            Block::Yaml(value) => format!("---\n{value}\n---"),
            Block::ThematicBreak => "---".into(),
            Block::Html(value) => value.clone(),
            Block::Paragraph(children) => {
                let checked = match parent {
                    Parent::Item { item, .. } if index == 0 => item.checked,
                    _ => None,
                };
                self.within(&[C::Phrasing], |writer| match checked {
                    Some(checked) => {
                        let space = [Inline::Text(" ".into())];
                        let children = if children.is_empty() { &space[..] } else { children };
                        let text = writer.phrasing(children, LINES);
                        format!("[{}] {text}", if checked { 'x' } else { ' ' })
                    }
                    None => writer.phrasing(children, LINES),
                })
            }
            Block::Heading { depth, children } => self.heading(*depth, children),
            Block::Blockquote(children) => self.quote(children),
            Block::Callout { kind, children } => {
                let inner = self.quote(children);
                let kind = kind.to_uppercase();
                let line = if inner.is_empty() { "" } else { "\n" };
                format!("> [!{kind}]{line}{inner}")
            }
            Block::Code { lang, meta, value } => {
                let fence = "`".repeat(longest_run(value, '`').max(2) + 1);
                let mut out = fence.clone();
                if !lang.is_empty() {
                    out += &self.within(&[C::CodeLang], |writer| {
                        safe(&writer.stack, lang, &fence, " ", true)
                    });
                    if !meta.is_empty() {
                        out.push(' ');
                        out += &self.within(&[C::CodeMeta], |writer| {
                            safe(&writer.stack, meta, &out, "\n", true)
                        });
                    }
                }
                fenced(out, value, &fence)
            }
            Block::Math(value) => {
                let fence = "$".repeat(longest_run(value, '$').max(1) + 1);
                fenced(fence.clone(), value, &fence)
            }
            Block::List(list) => self.list(list, index),
            Block::Table { align, rows } => {
                let around = Around { before: "|", after: "|" };
                let mut rows: Vec<Vec<String>> =
                    self.within(&[C::TableCell, C::Phrasing], |writer| {
                        let row = |row: &Vec<Vec<Inline>>| {
                            row.iter().map(|cell| writer.phrasing(cell, around)).collect()
                        };
                        rows.iter().map(row).collect()
                    });
                let longest = rows.iter().map(Vec::len).max().unwrap_or(0);
                let columns = if align.is_empty() { longest } else { align.len() };
                if let Some(head) = rows.first_mut()
                    && head.len() < columns
                {
                    head.resize(columns, String::new());
                }
                table::table(rows, align)
            }
            Block::Footnote { label, children } => {
                let label = self.within(&[C::Label], |writer| writer.safe(label, "[^", "]"));
                let mut out = format!("[^{label}]:");
                if !children.is_empty() {
                    let inner = self.flow(children, Parent::Other);
                    out.push(' ');
                    out += &indent_lines(&inner, |line, index| match line {
                        "" => String::new(),
                        _ if index == 0 => line.into(),
                        _ => format!("    {line}"),
                    });
                }
                out
            }
            Block::Directive { name, attributes, children } => {
                let content = self.flow(children, Parent::Other);
                let fence = ":".repeat(longest_colon_line(&content).max(2) + 1);
                let attributes = write_attributes(attributes);
                let line = if content.is_empty() { "" } else { "\n" };
                format!("{fence}{name}{attributes}{line}{content}\n{fence}")
            }
        }
    }

    fn quote(&mut self, children: &[Block]) -> String {
        let inner = self.within(&[C::Blockquote], |writer| writer.flow(children, Parent::Other));
        indent_lines(
            &inner,
            |line, _| {
                if line.is_empty() { ">".into() } else { format!("> {line}") }
            },
        )
    }

    fn heading(&mut self, depth: usize, children: &[Inline]) -> String {
        if is_setext(depth, children) {
            // A line break has no place in a `#` heading.
            let value = self.within(&[C::Phrasing], |writer| writer.phrasing(children, LINES));
            let last = value.rsplit(['\r', '\n']).next().unwrap_or("");
            let marker = if depth == 1 { "=" } else { "-" };
            let line = marker.repeat(last.encode_utf16().count());
            return format!("{value}\n{line}");
        }
        let around = Around { before: "# ", after: "\n" };
        let mut value =
            self.within(&[C::HeadingAtx, C::Phrasing], |writer| writer.phrasing(children, around));
        if let Some(first @ ('\t' | ' ')) = value.chars().next() {
            value.replace_range(..1, &encode_reference(first));
        }
        let marker = "#".repeat(depth);
        if value.is_empty() { marker } else { format!("{marker} {value}") }
    }

    fn list(&mut self, list: &List, index: usize) -> String {
        let bullets = if list.start.is_some() { ['.', ')'] } else { ['-', '*'] };
        let mut other = self.last_bullet == Some(bullets[0]);
        if list.start.is_none() {
            // `- - -` would be a line, and so would an item with `---`.
            let first_is_empty = list.items.first().is_some_and(|item| item.children.is_empty());
            let nested = self.stack.ends_with(&[C::List, C::ListItem, C::List, C::ListItem]);
            let all_first =
                index == 0 && matches!(self.indexes[..], [.., a, b, _] if a == 0 && b == 0);
            let has_rule =
                list.items.iter().any(|item| item.children.first() == Some(&Block::ThematicBreak));
            other = other || (first_is_empty && nested && all_first) || has_rule;
        }
        let bullet = bullets[usize::from(other)];
        let out = self.within(&[C::List], |writer| {
            let mut out = String::new();
            writer.indexes.push(0);
            for (index, item) in list.items.iter().enumerate() {
                if let Some(index_now) = writer.indexes.last_mut() {
                    *index_now = index;
                }
                if index > 0 {
                    let last = Child::Item(&list.items[index - 1]);
                    let parent = Parent::List { spread: list.spread };
                    out.push_str(if is_tight(last, Child::Item(item), parent) {
                        "\n"
                    } else {
                        "\n\n"
                    });
                }
                let marker = match list.start {
                    Some(start) => {
                        let start = if start > -1.0 { start } else { 1.0 };
                        format!("{}{bullet}", number_text(start + index as f64))
                    }
                    None => bullet.into(),
                };
                let parent = Parent::Item { spread: list.spread, item };
                let inner = writer.within(&[C::ListItem], |w| w.flow(&item.children, parent));
                let indent = " ".repeat(marker.len() + 1);
                out += &indent_lines(&inner, |line, index| match (line, index) {
                    ("", 0) => marker.clone(),
                    ("", _) => String::new(),
                    (_, 0) => format!("{marker} {line}"),
                    _ => format!("{indent}{line}"),
                });
                writer.last_bullet = None;
            }
            writer.indexes.pop();
            out
        });
        self.last_bullet = Some(bullet);
        out
    }

    fn phrasing(&mut self, children: &[Inline], around: Around) -> String {
        let parts = self.parts(children, around);
        phrasing::join(parts, around.before, around.after)
    }

    fn parts(&mut self, children: &[Inline], around: Around) -> Vec<Part> {
        let mut parts: Vec<Part> = Vec::new();
        let mut before: String = around.before.into();
        for (index, child) in children.iter().enumerate() {
            let after: String = match children.get(index + 1) {
                Some(next) => self.first_character(next),
                None => around.after.into(),
            };
            // HTML at the start of a line could be a block.
            if let (Some(Part::Text(previous)), Inline::Html(value)) = (parts.last_mut(), child)
                && matches!(&*before, "\r" | "\n")
                && html_kind(value) != Some(7)
            {
                let line = if previous.ends_with("\r\n") { 2 } else { 1 };
                previous.truncate(previous.len() - line);
                previous.push(' ');
                before = " ".into();
            }
            let marked: Option<(C, &'static [&'static str])> = match child {
                Inline::Strong(_) => Some((C::Strong, &["**", "__"])),
                Inline::Emphasis(_) => Some((C::Emphasis, &["*", "_"])),
                Inline::Delete(_) => Some((C::Strikethrough, &["~~", "~"])),
                _ => None,
            };
            if let Some((construct, markers)) = marked {
                let marker = markers[0];
                let around = Around { before: marker, after: marker };
                let inside =
                    self.within(&[construct], |writer| writer.parts(child.children(), around));
                if !inside.is_empty() {
                    parts.push(Part::Marked(Marked::new(inside, markers)));
                    before = marker[1..].into();
                    if before.is_empty() {
                        before = marker.into();
                    }
                }
                continue;
            }
            let value = self.inline(child, Around { before: &before, after: &after });
            if let Some(last) = value.chars().next_back() {
                before = last.into();
                parts.push(Part::Text(value));
            }
        }
        parts
    }

    /// The first character that `next` is written as.
    fn first_character(&mut self, next: &Inline) -> String {
        let first = match next {
            Inline::Strong(_) | Inline::Emphasis(_) => '*',
            Inline::Delete(_) => '~',
            Inline::Code(_) => '`',
            Inline::Math(_) => '$',
            Inline::Html(_) => '<',
            Inline::Image { .. } => '!',
            Inline::FootnoteReference(_) => '[',
            Inline::Link { .. } if is_autolink(next) => '<',
            Inline::Link { .. } => '[',
            Inline::Text(_) | Inline::Break => {
                let value = self.inline(next, Around { before: "", after: "" });
                return value.chars().next().map(String::from).unwrap_or_default();
            }
        };
        first.into()
    }

    /// Write a node that is not emphasis.
    fn inline(&mut self, node: &Inline, around: Around) -> String {
        match node {
            Inline::Text(value) => self.safe(value, around.before, around.after),
            Inline::Html(value) => value.clone(),
            Inline::Break if !needs_one_line(&self.stack) => "\\\n".into(),
            Inline::Break if around.before.contains(['\t', ' ']) => String::new(),
            Inline::Break => " ".into(),
            Inline::Code(value) => {
                let value = spanned(value, '`');
                if self.stack.contains(&C::TableCell) { escape_pipes(&value) } else { value }
            }
            Inline::Math(value) => spanned(value, '$'),
            Inline::FootnoteReference(label) => {
                let label = self.within(&[C::Reference], |writer| writer.safe(label, "[^", "]"));
                format!("[^{label}]")
            }
            Inline::Image { url, title, alt } => {
                let alt = self.within(&[C::Image, C::Label], |writer| writer.safe(alt, "![", "]"));
                let mut out = format!("![{alt}](");
                let title = (!title.is_empty()).then_some(title.as_str());
                self.within(&[C::Image], |writer| writer.resource(&mut out, url, title));
                out
            }
            Inline::Link { url, title, children } => {
                if is_autolink(node) {
                    let around = Around { before: "<", after: ">" };
                    let text = self.outside_phrasing(|writer| {
                        writer.within(&[C::Autolink], |writer| writer.phrasing(children, around))
                    });
                    return format!("<{text}>");
                }
                let inside = Around { before: "[", after: "](" };
                let text =
                    self.within(&[C::Link, C::Label], |writer| writer.phrasing(children, inside));
                let mut title = (!title.is_empty()).then_some(title.as_str());
                if title.is_none()
                    && !needs_brackets(url)
                    && around.before.ends_with(['\n', '\r'])
                    && looks_like_definition(&text)
                {
                    title = Some("");
                }
                let mut out = format!("[{text}](");
                self.within(&[C::Link], |writer| writer.resource(&mut out, url, title));
                out
            }
            // `parts` writes these.
            Inline::Strong(_) | Inline::Emphasis(_) | Inline::Delete(_) => String::new(),
        }
    }

    /// Write an address and a title, after the `(`.
    fn resource(&mut self, out: &mut String, url: &str, title: Option<&str>) {
        if needs_brackets(url) || (url.is_empty() && title.is_some()) {
            out.push('<');
            let url = self.within(&[C::DestinationLiteral], |writer| writer.safe(url, out, ">"));
            out.push_str(&url);
            out.push('>');
        } else {
            let after = if title.is_some() { " " } else { ")" };
            let url = self.within(&[C::DestinationRaw], |writer| writer.safe(url, out, after));
            out.push_str(&url);
        }
        if let Some(title) = title {
            out.push_str(" \"");
            let title = self.within(&[C::TitleQuote], |writer| writer.safe(title, out, "\""));
            out.push_str(&title);
            out.push('"');
        }
        out.push(')');
    }
}

fn is_tight(left: Child, right: Child, parent: Parent) -> bool {
    let (spread, is_item) = match parent {
        Parent::Other => return false,
        Parent::List { spread } => (spread, false),
        Parent::Item { spread, .. } => (spread, true),
    };
    if spread {
        return false;
    }
    // The last block in a quote or a list, which the next line could be part of.
    let mut tail = left;
    loop {
        let last = match tail {
            Child::Block(Block::Blockquote(children)) => children.last().map(Child::Block),
            Child::Block(Block::List(list)) => list.items.last().map(Child::Item),
            Child::Item(item) => item.children.last().map(Child::Block),
            Child::Block(_) => None,
        };
        match last {
            Some(last) => tail = last,
            None => break,
        }
    }
    let tail_is_paragraph = matches!(tail, Child::Block(Block::Paragraph(_)));
    let (Child::Block(left), Child::Block(right)) = (left, right) else {
        return true;
    };
    let starts_text = match right {
        Block::Paragraph(_) => true,
        Block::Heading { depth, children } => is_setext(*depth, children),
        _ => false,
    };
    let is_apart = match (left, right) {
        (Block::Table { .. }, Block::Table { .. }) => is_item,
        (Block::Table { .. }, _) => is_item && starts_text,
        (Block::Html(value), _) if matches!(html_kind(value), None | Some(6 | 7)) => true,
        (Block::Blockquote(_), Block::Blockquote(_)) => true,
        (Block::Paragraph(_), Block::List(list)) => {
            list.start.is_some_and(|start| start != 1.0)
                || list.items.first().is_some_and(|item| item.children.is_empty())
        }
        (Block::Paragraph(_), Block::ThematicBreak) => true,
        (_, Block::Html(value)) if tail_is_paragraph => {
            matches!(html_kind(value), None | Some(7))
        }
        _ => tail_is_paragraph && starts_text,
    };
    !is_apart
}

/// Whether a heading holds a line break, which it can only with a line under it.
fn is_setext(depth: usize, children: &[Inline]) -> bool {
    fn any(nodes: &[Inline], test: fn(&Inline) -> bool) -> bool {
        nodes.iter().any(|node| test(node) || any(node.children(), test))
    }
    let is_text = |node: &Inline| match node {
        Inline::Image { alt, .. } => !alt.is_empty(),
        _ => !node.value().is_empty(),
    };
    let is_broken = |node: &Inline| *node == Inline::Break || node.value().contains(['\n', '\r']);
    depth < 3 && any(children, is_text) && any(children, is_broken)
}

fn is_autolink(node: &Inline) -> bool {
    let Inline::Link { url, title, children } = node else { return false };
    let [Inline::Text(text)] = children.as_slice() else { return false };
    let is_scheme = |byte: &u8| matches!(byte, b'+' | b'-' | b'.') || byte.is_ascii_alphabetic();
    let scheme = url.bytes().take_while(|byte| is_scheme(byte)).count();
    title.is_empty()
        && (text == url || url.strip_prefix("mailto:") == Some(text))
        && url.starts_with(|char: char| char.is_ascii_alphabetic())
        && scheme > 1
        && url[scheme..].starts_with(':')
        && !url.contains(|char: char| char <= ' ' || matches!(char, '<' | '>' | '\u{7F}'))
}

/// Whether an address must be between `<` and `>`.
fn needs_brackets(url: &str) -> bool {
    url.starts_with('<') || url.contains(|char: char| char <= ' ' || char == '\u{7F}')
}

/// Whether a link at the start of a line would be read as a definition: `[a]:` is in its text.
fn looks_like_definition(text: &str) -> bool {
    let mut chars = text.chars();
    while let Some(char) = chars.next() {
        if char == ']' {
            return chars.next() == Some(':');
        } else if char == '\\' {
            chars.next();
        }
    }
    false
}

/// The kind of HTML that a value starts, numbered as in CommonMark.
fn html_kind(value: &str) -> Option<u8> {
    let rest = value.trim_start_matches(['\t', ' ']).strip_prefix('<')?;
    if let Some(rest) = rest.strip_prefix('!') {
        return match rest.bytes().next()? {
            b'-' => Some(2),
            b'[' => Some(5),
            byte => byte.is_ascii_alphabetic().then_some(4),
        };
    }
    if rest.starts_with('?') {
        return Some(3);
    }
    let closing = rest.starts_with('/');
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    if !rest.starts_with(|char: char| char.is_ascii_alphabetic()) {
        return None;
    }
    let end = rest.find(|char: char| char != '-' && !char.is_ascii_alphanumeric());
    let (name, rest) = rest.split_at(end.unwrap_or(rest.len()));
    let name = name.to_ascii_lowercase();
    if !closing && !rest.starts_with('/') && HTML_RAW.contains(&&*name) {
        return Some(1);
    }
    Some(if HTML_BLOCKS.contains(&&*name) { 6 } else { 7 })
}

/// Change each line, given the line and its number.
fn indent_lines(value: &str, change: impl Fn(&str, usize) -> String) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    let mut index = 0;
    while let Some(at) = rest.find(['\r', '\n']) {
        let end = if rest[at..].starts_with("\r\n") { at + 2 } else { at + 1 };
        out += &change(&rest[..at], index);
        out += &rest[at..end];
        rest = &rest[end..];
        index += 1;
    }
    out += &change(rest, index);
    out
}

fn runs(value: &str, marker: char) -> impl Iterator<Item = usize> {
    value.split(move |char| char != marker).map(str::len).filter(|size| *size > 0)
}

fn longest_run(value: &str, marker: char) -> usize {
    runs(value, marker).max().unwrap_or(0)
}

/// Code or math between fences.
fn fenced(mut out: String, value: &str, fence: &str) -> String {
    out.push('\n');
    if !value.is_empty() {
        out.push_str(value);
        out.push('\n');
    }
    out.push_str(fence);
    out
}

/// Code or math in text, between the shortest run of markers that is not in it.
fn spanned(value: &str, marker: char) -> String {
    let sizes: Vec<_> = runs(value, marker).collect();
    let size = (1..).find(|size| !sizes.contains(size)).unwrap_or(1);
    let fence = String::from(marker).repeat(size);
    let is_space = |char: char| matches!(char, '\n' | '\r' | ' ');
    let is_padded = value.starts_with(is_space) && value.ends_with(is_space);
    let pad = !value.chars().all(is_space)
        && (is_padded || value.starts_with(marker) || value.ends_with(marker));
    let space = if pad { " " } else { "" };
    let value = join_unsafe_lines(&format!("{space}{value}{space}"));
    format!("{fence}{value}{fence}")
}

/// In a table, a `|` in code is escaped too.
fn escape_pipes(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut escapes = 0;
    for char in value.chars() {
        if char == '|' && escapes % 2 == 0 {
            out.push('\\');
        }
        escapes = if char == '\\' { escapes + 1 } else { 0 };
        out.push(char);
    }
    out
}

/// The most colons on a line that has nothing else, which could close a directive.
fn longest_colon_line(value: &str) -> usize {
    let lines = value.split(['\r', '\n']).map(|line| line.trim_matches(['\t', ' ']));
    lines.filter(|line| line.bytes().all(|byte| byte == b':')).map(str::len).max().unwrap_or(0)
}

/// `{id=a title="A title"}`.
fn write_attributes(attributes: &[(&'static str, String)]) -> String {
    if attributes.is_empty() {
        return String::new();
    }
    let attributes = attributes.iter().map(|(name, value)| {
        if value.is_empty() {
            return (*name).into();
        }
        // What would be read as a character reference.
        let mut text = String::with_capacity(value.len());
        for (at, char) in value.char_indices() {
            let next = value.as_bytes().get(at + 1);
            if char == '&' && next.is_some_and(|next| *next == b'#' || next.is_ascii_alphabetic()) {
                text.push_str("&#x26;");
            } else {
                text.push(char);
            }
        }
        let must_quote = |char| "\t\n\r \"'<=>`}".contains(char);
        if !text.contains(must_quote) {
            return format!("{name}={text}");
        }
        let text = text.replace('"', "&#x22;").replace('\n', "&#xA;").replace('\r', "&#xD;");
        format!("{name}=\"{text}\"")
    });
    format!("{{{}}}", attributes.collect::<Vec<_>>().join(" "))
}
