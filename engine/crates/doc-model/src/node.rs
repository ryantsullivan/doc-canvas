//! Nodes, which never change: a change makes new ones, which share what stayed the same.

use crate::attrs::Attrs;
use crate::fragment::{Fragment, Visit};
use crate::mark::Mark;
use crate::resolve::Resolved;
use crate::schema::{NodeType, schema};
use crate::slice::{Slice, replace};
use crate::text::Text;
use crate::{Error, Result};
use doc_markdown as json;
use serde_json::{Map, Value};
use std::sync::Arc;

#[derive(Clone, Debug)]
pub struct Node(Arc<Inner>);

#[derive(Debug)]
struct Inner {
    kind: &'static NodeType,
    attrs: Attrs,
    content: Fragment,
    marks: Vec<Mark>,
    text: Option<Text>,
}

impl PartialEq for Node {
    fn eq(&self, other: &Self) -> bool {
        self.is(other)
            || (self.has_same_markup(other)
                && self.0.text == other.0.text
                && self.0.content == other.0.content)
    }
}

impl Node {
    pub fn new(
        name: &str,
        attrs: Option<&Map<String, Value>>,
        content: Fragment,
        mut marks: Vec<Mark>,
    ) -> Result<Self> {
        let kind = schema().node(name).filter(|kind| !kind.is_text());
        let kind = kind.ok_or_else(|| Error::new(format!("There is no block {name}.")))?;
        Mark::sort(&mut marks);
        Ok(Self::with_kind(kind, Attrs::fill(&kind.defaults, attrs), content, marks))
    }

    pub(crate) fn with_kind(
        kind: &'static NodeType,
        attrs: Attrs,
        content: Fragment,
        marks: Vec<Mark>,
    ) -> Self {
        Self(Arc::new(Inner { kind, attrs, content, marks, text: None }))
    }

    /// Text, which cannot be empty.
    pub fn from_text(value: &str, mut marks: Vec<Mark>) -> Self {
        debug_assert!(!value.is_empty());
        Mark::sort(&mut marks);
        Self::from_sized(Text::new(value), marks)
    }

    fn from_sized(text: Text, marks: Vec<Mark>) -> Self {
        let (attrs, content) = Default::default();
        let kind = schema().known("text");
        Self(Arc::new(Inner { kind, attrs, content, marks, text: Some(text) }))
    }

    /// A document that holds an empty paragraph.
    pub fn empty_doc() -> Self {
        let paragraph = Self::empty_paragraph();
        Self::with_kind(schema().known("doc"), Attrs::default(), paragraph.into(), Vec::new())
    }

    pub fn empty_paragraph() -> Self {
        let kind = schema().known("paragraph");
        Self::with_kind(kind, kind.defaults.clone(), Fragment::default(), Vec::new())
    }

    /// A node with as little in it as it can have.
    pub(crate) fn filled(kind: &'static NodeType) -> Option<Self> {
        let content = kind.content().fill_before(&[], true)?;
        Some(Self::with_kind(kind, kind.defaults.clone(), content, Vec::new()))
    }

    pub fn from_json(node: &json::Node) -> Result<Self> {
        let marks = node.marks.iter().map(|mark| Mark::new(&mark.kind, mark.attrs.as_ref()));
        let marks = marks.collect::<Result<Vec<_>>>()?;
        if node.kind == "text" {
            let text = node.text.as_deref().filter(|text| !text.is_empty());
            let text = text.ok_or_else(|| Error::new("There is an empty text."))?;
            return Ok(Self::from_text(text, marks));
        }
        let content = node.content.iter().map(Self::from_json).collect::<Result<_>>()?;
        Self::new(&node.kind, node.attrs.as_ref(), Fragment::from_nodes(content), marks)
    }

    pub fn to_json(&self) -> json::Node {
        let attrs = |attrs: &Attrs| Some(attrs.map().clone()).filter(|map| !map.is_empty());
        let marks = self
            .marks()
            .iter()
            .map(|mark| json::Mark { kind: mark.name().into(), attrs: attrs(mark.attrs()) });
        json::Node {
            kind: self.name().into(),
            attrs: attrs(self.attrs()),
            content: self.children().iter().map(Self::to_json).collect(),
            marks: marks.collect(),
            text: self.0.text.as_ref().map(|text| text.as_str().into()),
        }
    }

    pub fn kind(&self) -> &'static NodeType {
        self.0.kind
    }

    pub fn name(&self) -> &'static str {
        &self.0.kind.name
    }

    pub fn attrs(&self) -> &Attrs {
        &self.0.attrs
    }

    pub fn marks(&self) -> &[Mark] {
        &self.0.marks
    }

    pub fn content(&self) -> &Fragment {
        &self.0.content
    }

    pub fn children(&self) -> &[Node] {
        self.0.content.nodes()
    }

    /// The text of a text node.
    pub fn text(&self) -> &str {
        self.0.text.as_ref().map_or("", Text::as_str)
    }

    pub fn is_text(&self) -> bool {
        self.0.text.is_some()
    }

    pub fn is_inline(&self) -> bool {
        self.0.kind.is_inline
    }

    pub fn is_textblock(&self) -> bool {
        self.0.kind.is_textblock()
    }

    pub fn is_leaf(&self) -> bool {
        self.0.kind.is_leaf
    }

    /// Whether both are the same value, not only equal.
    pub fn is(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    /// How many positions it takes up: one for each unit of text, one for a node that holds nothing,
    /// and otherwise one on each side of its content.
    pub fn size(&self) -> usize {
        match &self.0.text {
            Some(text) => text.size(),
            None if self.is_leaf() => 1,
            None => self.0.content.size() + 2,
        }
    }

    pub(crate) fn has_same_markup(&self, other: &Self) -> bool {
        self.kind() == other.kind()
            && self.attrs() == other.attrs()
            && self.marks() == other.marks()
    }

    /// With other content. Text stays as it is.
    pub fn with_content(&self, content: Fragment) -> Self {
        if self.is_text() {
            return self.clone();
        }
        Self::with_kind(self.kind(), self.attrs().clone(), content, self.marks().to_vec())
    }

    /// With other attributes, of those that the schema has here. Text stays as it is.
    pub fn with_attrs(&self, attrs: Attrs) -> Self {
        if self.is_text() {
            return self.clone();
        }
        let attrs = Attrs::fill(&self.kind().defaults, Some(attrs.map()));
        Self::with_kind(self.kind(), attrs, self.content().clone(), self.marks().to_vec())
    }

    pub fn with_marks(&self, marks: Vec<Mark>) -> Self {
        let Inner { kind, attrs, content, text, .. } = &*self.0;
        let (attrs, content, text) = (attrs.clone(), content.clone(), text.clone());
        Self(Arc::new(Inner { kind, attrs, content, marks, text }))
    }

    pub(crate) fn with_text(&self, text: &str) -> Self {
        Self::from_sized(Text::new(text), self.marks().to_vec())
    }

    /// The node with only what is between two positions in it.
    pub fn cut(&self, from: usize, to: usize) -> Self {
        match &self.0.text {
            Some(text) if from == 0 && to >= text.size() => self.clone(),
            Some(text) => self.with_text(text.slice(from, to)),
            None => self.with_content(self.content().cut(from, to)),
        }
    }

    /// The part between two positions, open where those are inside of nodes.
    pub fn slice(&self, from: usize, to: usize) -> Result<Slice> {
        if from == to {
            return Ok(Slice::default());
        }
        let (from, to) = (self.resolve(from)?, self.resolve(to)?);
        let depth = from.shared_depth(to.at);
        let start = from.start(depth);
        Ok(Slice {
            content: from.node(depth).content().cut(from.at - start, to.at - start),
            open_start: from.depth() - depth,
            open_end: to.depth() - depth,
        })
    }

    pub fn replace(&self, from: usize, to: usize, slice: &Slice) -> Result<Self> {
        replace(&self.resolve(from)?, &self.resolve(to)?, slice)
    }

    pub fn resolve(&self, at: usize) -> Result<Resolved> {
        Resolved::new(self, at)
    }

    /// The node that starts at a position, or the text that holds it.
    pub fn node_at(&self, mut at: usize) -> Option<&Node> {
        let mut node = self;
        loop {
            let (index, start) = node.content().find(at).ok()?;
            node = node.content().get(index)?;
            if start == at || node.is_text() {
                return Some(node);
            }
            at -= start + 1;
        }
    }

    /// Visit the nodes in it that have a part between two positions; see `Fragment::visit`.
    pub fn visit_between<'a>(
        &'a self,
        from: usize,
        to: usize,
        mut visit: impl FnMut(Visit<'a>) -> bool,
    ) {
        self.content().visit((from, to), 0, self, &mut visit);
    }

    /// Visit the nodes in it.
    pub fn visit<'a>(&'a self, visit: impl FnMut(Visit<'a>) -> bool) {
        self.visit_between(0, self.content().size(), visit);
    }

    /// The text between two positions, with `separator` between blocks and `leaf` for each node that
    /// holds nothing.
    pub fn text_between(&self, from: usize, to: usize, separator: &str, leaf: &str) -> String {
        if let Some(text) = &self.0.text {
            return text.slice(from, to).into();
        }
        let mut result = String::new();
        let mut is_first = true;
        self.visit_between(from, to, |Visit { node, at, .. }| {
            let text = match &node.0.text {
                Some(text) => text.slice(from.saturating_sub(at), to - at),
                None if node.is_leaf() => leaf,
                None => "",
            };
            let is_line = (node.is_leaf() && !text.is_empty()) || node.is_textblock();
            if !node.is_inline() && is_line && !separator.is_empty() {
                if !is_first {
                    result.push_str(separator);
                }
                is_first = false;
            }
            result.push_str(text);
            true
        });
        result
    }

    /// All text in it.
    pub fn all_text(&self) -> String {
        self.text_between(0, self.size(), "", "")
    }

    /// Whether the nodes from one index to another can be replaced with others.
    pub fn can_replace(&self, from: usize, to: usize, nodes: &[Node]) -> bool {
        let children = self.children();
        let start = children.get(..from).and_then(|before| self.kind().content().after_all(before));
        let end = start.and_then(|start| start.after_all(nodes));
        end.zip(children.get(to..)).and_then(|(end, rest)| end.after_all(rest)).is_some_and(|end| {
            end.is_end() && nodes.iter().all(|node| self.kind().allows_marks_of(node))
        })
    }

    /// Whether the schema allows what is directly in it.
    pub fn can_hold_content(&self) -> bool {
        self.kind().is_valid_content(self.content())
    }

    /// Whether everything in it, and every mark, is where the schema allows it.
    pub fn is_valid(&self) -> bool {
        let marks = self.marks().iter().fold(Vec::new(), |marks, mark| mark.add_to(&marks));
        self.can_hold_content()
            && marks == self.marks()
            && self.children().iter().all(Self::is_valid)
    }
}
