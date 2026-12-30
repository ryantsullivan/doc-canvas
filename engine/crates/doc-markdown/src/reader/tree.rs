//! What a Markdown file says, as a tree: the parts of `mdast` that the editor's document needs.

use std::ops::Range;

/// Where a node is in the source, in bytes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Align {
    Left,
    Right,
    Center,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DirectiveKind {
    Container,
    Leaf,
    Text,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Parent {
    pub children: Vec<Node>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Text {
    pub value: String,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Heading {
    pub depth: u8,
    pub children: Vec<Node>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Code {
    pub lang: Option<String>,
    pub meta: Option<String>,
    pub value: String,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct List {
    pub ordered: bool,
    pub start: Option<u32>,
    pub spread: bool,
    pub items: Vec<ListItem>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ListItem {
    pub spread: bool,
    pub checked: Option<bool>,
    pub children: Vec<Node>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    pub align: Vec<Option<Align>>,
    /// The cells of each row, and what is in each cell.
    pub rows: Vec<Vec<Vec<Node>>>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    pub url: String,
    pub title: Option<String>,
    pub children: Vec<Node>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Image {
    pub url: String,
    pub title: Option<String>,
    pub alt: String,
    /// What `alt` is the text of, until all of it is read.
    pub(super) label: Vec<Node>,
    pub span: Span,
}

/// A footnote, or a reference to one: `children` is empty for a reference.
#[derive(Clone, Debug, PartialEq)]
pub struct Footnote {
    pub label: String,
    pub children: Vec<Node>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Directive {
    pub kind: DirectiveKind,
    pub name: String,
    /// The attributes as they were written, with the braces.
    pub attributes: Option<String>,
    /// Where the label of a directive in text is, until it is read into `children`.
    pub(super) label: Vec<Range<usize>>,
    pub children: Vec<Node>,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Node {
    // Blocks.
    Blockquote(Parent),
    Code(Code),
    Definition(Span),
    Footnote(Footnote),
    Heading(Heading),
    List(List),
    /// Math on lines of its own.
    Math(Text),
    Paragraph(Parent),
    Table(Table),
    ThematicBreak(Span),
    Yaml(Text),
    // In blocks and in text.
    Directive(Directive),
    Html(Text),
    // In text.
    Break(Span),
    Delete(Parent),
    Emphasis(Parent),
    FootnoteReference(Footnote),
    Image(Image),
    /// An image that takes its address from a definition: `url` is empty.
    ImageReference(Image),
    InlineCode(Text),
    InlineMath(Text),
    Link(Link),
    /// A link that takes its address from a definition.
    LinkReference(Parent),
    Strong(Parent),
    Text(Text),
}

impl Node {
    pub fn span(&self) -> Span {
        match self {
            Node::Blockquote(node)
            | Node::Paragraph(node)
            | Node::Delete(node)
            | Node::Emphasis(node)
            | Node::LinkReference(node)
            | Node::Strong(node) => node.span,
            Node::Math(node)
            | Node::Yaml(node)
            | Node::Html(node)
            | Node::InlineCode(node)
            | Node::InlineMath(node)
            | Node::Text(node) => node.span,
            Node::Definition(span) | Node::ThematicBreak(span) | Node::Break(span) => *span,
            Node::Code(node) => node.span,
            Node::Footnote(node) | Node::FootnoteReference(node) => node.span,
            Node::Heading(node) => node.span,
            Node::List(node) => node.span,
            Node::Table(node) => node.span,
            Node::Directive(node) => node.span,
            Node::Image(node) | Node::ImageReference(node) => node.span,
            Node::Link(node) => node.span,
        }
    }

    /// Do something with each list of children of a node, such as those of each cell of a table.
    pub fn each_children(&mut self, act: &mut dyn FnMut(&mut Vec<Node>)) {
        match self {
            Node::Blockquote(node)
            | Node::Paragraph(node)
            | Node::Delete(node)
            | Node::Emphasis(node)
            | Node::LinkReference(node)
            | Node::Strong(node) => act(&mut node.children),
            Node::Footnote(node) => act(&mut node.children),
            Node::Heading(node) => act(&mut node.children),
            Node::Directive(node) => act(&mut node.children),
            Node::Link(node) => act(&mut node.children),
            Node::Image(node) | Node::ImageReference(node) => act(&mut node.label),
            Node::List(node) => node.items.iter_mut().for_each(|item| act(&mut item.children)),
            Node::Table(node) => node.rows.iter_mut().flatten().for_each(act),
            _ => {}
        }
    }

    /// The text of a node, as `mdast-util-to-string` gives it.
    pub fn push_text(&self, out: &mut String) {
        let all = |nodes: &[Node], out: &mut String| nodes.iter().for_each(|n| n.push_text(out));
        match self {
            Node::Math(node)
            | Node::Yaml(node)
            | Node::Html(node)
            | Node::InlineCode(node)
            | Node::InlineMath(node)
            | Node::Text(node) => out.push_str(&node.value),
            Node::Code(node) => out.push_str(&node.value),
            Node::Image(node) | Node::ImageReference(node) => out.push_str(&node.alt),
            Node::Blockquote(node)
            | Node::Paragraph(node)
            | Node::Delete(node)
            | Node::Emphasis(node)
            | Node::LinkReference(node)
            | Node::Strong(node) => all(&node.children, out),
            Node::Footnote(node) | Node::FootnoteReference(node) => all(&node.children, out),
            Node::Heading(node) => all(&node.children, out),
            Node::Directive(node) => all(&node.children, out),
            Node::Link(node) => all(&node.children, out),
            Node::List(node) => node.items.iter().for_each(|item| all(&item.children, out)),
            Node::Table(node) => node.rows.iter().flatten().for_each(|cell| all(cell, out)),
            Node::Definition(_) | Node::ThematicBreak(_) | Node::Break(_) => {}
        }
    }
}
