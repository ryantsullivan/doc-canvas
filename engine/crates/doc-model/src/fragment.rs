//! The nodes in a node.

use crate::node::Node;
use crate::{Error, Result};
use std::sync::Arc;

/// Nodes next to each other, with no two texts next to each other that have the same marks.
#[derive(Clone, Debug, Default)]
pub struct Fragment {
    nodes: Arc<Vec<Node>>,
    size: usize,
}

impl PartialEq for Fragment {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.nodes, &other.nodes)
            || (self.size == other.size && self.nodes == other.nodes)
    }
}

impl From<Node> for Fragment {
    fn from(node: Node) -> Self {
        Self::new(vec![node])
    }
}

impl Fragment {
    /// For nodes that need no joining.
    pub(crate) fn new(nodes: Vec<Node>) -> Self {
        let size = nodes.iter().map(Node::size).sum();
        Self { nodes: Arc::new(nodes), size }
    }

    /// Join texts that have the same marks.
    pub fn from_nodes(nodes: Vec<Node>) -> Self {
        let mut joined = Vec::with_capacity(nodes.len());
        nodes.into_iter().for_each(|node| push(&mut joined, node));
        Self::new(joined)
    }

    pub fn nodes(&self) -> &[Node] {
        &self.nodes
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// How many positions it takes up.
    pub fn size(&self) -> usize {
        self.size
    }

    pub fn get(&self, index: usize) -> Option<&Node> {
        self.nodes.get(index)
    }

    pub fn first(&self) -> Option<&Node> {
        self.nodes.first()
    }

    pub fn last(&self) -> Option<&Node> {
        self.nodes.last()
    }

    /// The nodes with where each starts.
    pub fn with_offsets(&self) -> impl Iterator<Item = (usize, &Node)> {
        self.nodes.iter().scan(0, |at, node| {
            let start = *at;
            *at += node.size();
            Some((start, node))
        })
    }

    pub fn append(&self, other: &Fragment) -> Fragment {
        if other.is_empty() {
            return self.clone();
        }
        if self.is_empty() {
            return other.clone();
        }
        let mut nodes = Vec::with_capacity(self.len() + other.len());
        nodes.extend_from_slice(&self.nodes);
        push(&mut nodes, other.nodes[0].clone());
        nodes.extend_from_slice(&other.nodes[1..]);
        Self { nodes: Arc::new(nodes), size: self.size + other.size }
    }

    /// What is between two positions.
    pub fn cut(&self, from: usize, to: usize) -> Fragment {
        if from == 0 && to >= self.size {
            return self.clone();
        }
        if from >= to {
            return Fragment::default();
        }
        let mut nodes = Vec::new();
        for (start, node) in self.with_offsets() {
            if start >= to {
                break;
            }
            let end = start + node.size();
            if end <= from {
                continue;
            }
            if start >= from && end <= to {
                nodes.push(node.clone());
            } else {
                // What is in a node starts after its opening.
                let inside = start + usize::from(!node.is_text());
                nodes.push(node.cut(from.saturating_sub(inside), to.saturating_sub(inside)));
            }
        }
        Self::new(nodes)
    }

    pub(crate) fn cut_nodes(&self, from: usize, to: usize) -> Fragment {
        Self::new(self.nodes.get(from..to).unwrap_or(&[]).to_vec())
    }

    pub(crate) fn with_node(&self, index: usize, node: Node) -> Fragment {
        let mut nodes = Vec::clone(&self.nodes);
        if let Some(old) = nodes.get_mut(index) {
            *old = node;
        }
        Self::new(nodes)
    }

    /// The node that holds a position, or that starts there, and where that node starts. At the end,
    /// the index after the last node.
    pub(crate) fn find(&self, at: usize) -> Result<(usize, usize)> {
        if at >= self.size {
            let is_end = at == self.size;
            return if is_end { Ok((self.len(), at)) } else { Err(Error::outside(at)) };
        }
        let mut start = 0;
        for (index, node) in self.nodes.iter().enumerate() {
            let end = start + node.size();
            if end > at {
                return Ok((index, start));
            }
            start = end;
        }
        Ok((self.len(), at))
    }

    /// Visit the nodes that have a part between two positions, with where each starts, what it is in
    /// and its index there. What is in a node is visited too when `visit` gives `true`.
    pub(crate) fn visit<'a>(
        &'a self,
        (from, to): (usize, usize),
        start: usize,
        parent: &'a Node,
        visit: &mut dyn FnMut(Visit<'a>) -> bool,
    ) {
        for (index, (offset, node)) in self.with_offsets().enumerate() {
            if offset >= to {
                break;
            }
            let end = offset + node.size();
            if end > from
                && visit(Visit { node, at: start + offset, parent, index })
                && node.content().size() > 0
            {
                let inside = offset + 1;
                let range = (from.saturating_sub(inside), node.content().size().min(to - inside));
                node.content().visit(range, start + inside, node, visit);
            }
        }
    }
}

/// A node that is visited.
#[derive(Clone, Copy)]
pub struct Visit<'a> {
    pub node: &'a Node,
    pub at: usize,
    pub parent: &'a Node,
    /// Which child of its parent it is.
    pub index: usize,
}

impl Visit<'_> {
    pub fn end(&self) -> usize {
        self.at + self.node.size()
    }
}

/// Add a node, joined to the last one when both are text with the same marks.
pub(crate) fn push(nodes: &mut Vec<Node>, node: Node) {
    match nodes.last_mut() {
        Some(last) if node.is_text() && last.is_text() && last.marks() == node.marks() => {
            *last = last.with_text(&format!("{}{}", last.text(), node.text()));
        }
        _ => nodes.push(node),
    }
}
