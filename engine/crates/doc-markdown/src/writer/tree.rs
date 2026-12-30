//! What to write, as a tree: the parts of `mdast` that the editor's document turns into.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Align {
    Left,
    Right,
    Center,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Block {
    Yaml(String),
    Paragraph(Vec<Inline>),
    Heading { depth: usize, children: Vec<Inline> },
    ThematicBreak,
    Blockquote(Vec<Block>),
    Callout { kind: String, children: Vec<Block> },
    Code { lang: String, meta: String, value: String },
    Math(String),
    List(List),
    Table { align: Vec<Option<Align>>, rows: Vec<Vec<Vec<Inline>>> },
    Footnote { label: String, children: Vec<Block> },
    Directive { name: &'static str, attributes: Vec<(&'static str, String)>, children: Vec<Block> },
    Html(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct List {
    /// The number of the first item, in an ordered list.
    pub start: Option<f64>,
    pub spread: bool,
    pub items: Vec<Item>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub checked: Option<bool>,
    pub children: Vec<Block>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Inline {
    Text(String),
    Strong(Vec<Inline>),
    Emphasis(Vec<Inline>),
    Delete(Vec<Inline>),
    Code(String),
    Math(String),
    Html(String),
    Link { url: String, title: String, children: Vec<Inline> },
    Image { url: String, title: String, alt: String },
    FootnoteReference(String),
    Break,
}

impl Inline {
    pub fn children(&self) -> &[Inline] {
        match self {
            Inline::Strong(children)
            | Inline::Emphasis(children)
            | Inline::Delete(children)
            | Inline::Link { children, .. } => children,
            _ => &[],
        }
    }

    /// The text of a node that has no children.
    pub fn value(&self) -> &str {
        match self {
            Inline::Text(value)
            | Inline::Code(value)
            | Inline::Math(value)
            | Inline::Html(value) => value,
            _ => "",
        }
    }
}
