//! A position with everything around it.

use crate::node::Node;
use crate::{Error, Result};

/// A position. Depths count the nodes that it is in, from 0 for the document.
#[derive(Clone, Debug)]
pub struct Resolved {
    pub at: usize,
    path: Vec<Level>,
    parent_offset: usize,
}

#[derive(Clone, Debug)]
struct Level {
    node: Node,
    /// Which node in it holds the position, or comes after it.
    index: usize,
    /// Where that starts in the document.
    start: usize,
}

impl Resolved {
    pub(crate) fn new(doc: &Node, at: usize) -> Result<Self> {
        let mut path = Vec::new();
        let mut start = 0;
        let mut parent_offset = at;
        let mut node = doc;
        loop {
            let (index, offset) =
                node.content().find(parent_offset).map_err(|_| Error::outside(at))?;
            path.push(Level { node: node.clone(), index, start: start + offset });
            let rest = parent_offset - offset;
            if rest == 0 {
                break;
            }
            match node.content().get(index) {
                Some(child) if !child.is_text() => node = child,
                _ => break,
            }
            parent_offset = rest - 1;
            start += offset + 1;
        }
        Ok(Self { at, path, parent_offset })
    }

    pub fn depth(&self) -> usize {
        self.path.len() - 1
    }

    pub fn node(&self, depth: usize) -> &Node {
        &self.path[depth].node
    }

    pub fn parent(&self) -> &Node {
        self.node(self.depth())
    }

    /// Where it is in its parent.
    pub fn parent_offset(&self) -> usize {
        self.parent_offset
    }

    pub fn index(&self, depth: usize) -> usize {
        self.path[depth].index
    }

    pub fn index_after(&self, depth: usize) -> usize {
        self.index(depth) + usize::from(depth != self.depth() || self.text_offset() > 0)
    }

    /// Where the content of the node at a depth starts.
    pub fn start(&self, depth: usize) -> usize {
        if depth == 0 { 0 } else { self.path[depth - 1].start + 1 }
    }

    pub fn end(&self, depth: usize) -> usize {
        self.start(depth) + self.node(depth).content().size()
    }

    /// Where the node at a depth starts; for the document, its start.
    pub fn before(&self, depth: usize) -> usize {
        match depth.checked_sub(1) {
            Some(outer) if depth <= self.depth() => self.path[outer].start,
            Some(_) => self.at,
            None => 0,
        }
    }

    pub fn after(&self, depth: usize) -> usize {
        match depth.checked_sub(1) {
            Some(outer) if depth <= self.depth() => {
                self.path[outer].start + self.path[depth].node.size()
            }
            Some(_) => self.at,
            None => self.path[0].node.content().size(),
        }
    }

    /// How far it is in a text.
    pub(crate) fn text_offset(&self) -> usize {
        self.path.last().map_or(0, |level| self.at - level.start)
    }

    /// What is right after it, from there.
    pub(crate) fn node_after(&self) -> Option<Node> {
        let node = self.parent().content().get(self.index(self.depth()))?;
        let offset = self.text_offset();
        Some(if offset > 0 { node.cut(offset, node.size()) } else { node.clone() })
    }

    pub(crate) fn node_before(&self) -> Option<Node> {
        let index = self.index(self.depth());
        let offset = self.text_offset();
        if offset > 0 {
            return Some(self.parent().content().get(index)?.cut(0, offset));
        }
        self.parent().content().get(index.checked_sub(1)?).cloned()
    }

    /// The depth of the innermost node that holds another position too.
    pub fn shared_depth(&self, at: usize) -> usize {
        let holds = |depth: &usize| self.start(*depth) <= at && self.end(*depth) >= at;
        (1..=self.depth()).rev().find(holds).unwrap_or(0)
    }

    pub fn has_same_parent(&self, other: &Self) -> bool {
        self.at - self.parent_offset == other.at - other.parent_offset
    }
}
