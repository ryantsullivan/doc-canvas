//! What a document can hold. `schema.json` is written from the editor's own schema by
//! `packages/core/test/engine-schema.test.ts`, so the two cannot differ.

use crate::attrs::Attrs;
use crate::content::Matches;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::LazyLock;

#[derive(Deserialize)]
struct Spec {
    nodes: Vec<NodeSpec>,
    marks: Vec<MarkSpec>,
}

#[derive(Deserialize)]
struct NodeSpec {
    name: String,
    content: String,
    group: String,
    inline: bool,
    isolating: bool,
    /// Whether what is in it can have marks.
    marks: bool,
    attrs: Map<String, Value>,
}

#[derive(Deserialize)]
struct MarkSpec {
    name: String,
    /// The marks that cannot be on the same text.
    excludes: Vec<String>,
    attrs: Map<String, Value>,
}

/// A kind of node. There is one value for each, in the schema.
#[derive(Debug)]
pub struct NodeType {
    pub name: String,
    pub(crate) id: usize,
    pub(crate) groups: Vec<String>,
    pub is_inline: bool,
    pub is_isolating: bool,
    /// It can hold nothing. Text is a leaf too.
    pub is_leaf: bool,
    /// What it holds is inline.
    pub has_inline: bool,
    /// Whether the text in it can have marks.
    pub allows_marks: bool,
    pub defaults: Attrs,
    /// Where matching its content starts.
    pub(crate) start: usize,
}

/// A kind of mark, in the order in which marks are kept.
#[derive(Debug)]
pub struct MarkType {
    pub name: String,
    pub(crate) rank: usize,
    excludes: Vec<usize>,
    pub defaults: Attrs,
}

pub struct Schema {
    pub(crate) nodes: Vec<NodeType>,
    marks: Vec<MarkType>,
    node_ids: HashMap<String, usize>,
    pub(crate) matches: Matches,
}

static SCHEMA: LazyLock<Schema> = LazyLock::new(Schema::load);

pub fn schema() -> &'static Schema {
    &SCHEMA
}

impl Schema {
    fn load() -> Self {
        let spec: Spec =
            serde_json::from_str(include_str!("schema.json")).expect("schema.json is a schema");
        let mut nodes: Vec<_> = spec
            .nodes
            .iter()
            .enumerate()
            .map(|(id, node)| NodeType {
                name: node.name.clone(),
                id,
                groups: node.group.split(' ').map(Into::into).collect(),
                is_inline: node.inline,
                is_isolating: node.isolating,
                is_leaf: node.content.is_empty(),
                has_inline: false,
                allows_marks: node.marks,
                defaults: Attrs::from_map(node.attrs.clone()),
                start: 0,
            })
            .collect();
        let mut matches = Matches::default();
        for index in 0..nodes.len() {
            let start = matches.parse(&spec.nodes[index].content, &nodes);
            nodes[index].start = start;
            nodes[index].has_inline =
                matches.first(start).is_some_and(|kind| nodes[kind].is_inline);
        }
        let rank = |name: &String| spec.marks.iter().position(|mark| mark.name == *name);
        let marks = spec.marks.iter().enumerate().map(|(index, mark)| MarkType {
            name: mark.name.clone(),
            rank: index,
            excludes: mark.excludes.iter().filter_map(rank).collect(),
            defaults: Attrs::from_map(mark.attrs.clone()),
        });
        let marks = marks.collect();
        let node_ids = nodes.iter().map(|node| (node.name.clone(), node.id)).collect();
        Self { nodes, marks, node_ids, matches }
    }

    pub fn node(&self, name: &str) -> Option<&NodeType> {
        self.node_ids.get(name).map(|id| &self.nodes[*id])
    }

    pub fn mark(&self, name: &str) -> Option<&MarkType> {
        self.marks.iter().find(|mark| mark.name == name)
    }

    pub fn marks(&self) -> &[MarkType] {
        &self.marks
    }

    /// A kind of node that the schema is known to have.
    pub(crate) fn known(&self, name: &str) -> &NodeType {
        self.node(name).unwrap_or_else(|| unreachable!("the schema has a {name}"))
    }
}

impl NodeType {
    pub fn is_text(&self) -> bool {
        self.name == "text"
    }

    pub fn is_textblock(&self) -> bool {
        !self.is_inline && self.has_inline
    }
}

impl PartialEq for NodeType {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}

impl MarkType {
    /// Whether a text can have more than one of these, with other attributes.
    pub fn can_repeat(&self) -> bool {
        !self.excludes(self)
    }

    pub(crate) fn excludes(&self, other: &MarkType) -> bool {
        self.excludes.contains(&other.rank)
    }
}

impl PartialEq for MarkType {
    fn eq(&self, other: &Self) -> bool {
        self.rank == other.rank
    }
}
