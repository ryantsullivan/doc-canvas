//! A part of a document, and how it takes the place of another part. It follows `replace.js` of
//! `prosemirror-model`.

use crate::fragment::{Fragment, push};
use crate::node::Node;
use crate::resolve::Resolved;
use crate::schema::NodeType;
use crate::{Error, Result};

/// Nodes, of which the first and last ones can be open: only a part of them is there.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Slice {
    pub content: Fragment,
    /// How many nodes are open at the start.
    pub open_start: usize,
    pub open_end: usize,
}

impl From<Fragment> for Slice {
    fn from(content: Fragment) -> Self {
        Self { content, open_start: 0, open_end: 0 }
    }
}

impl Slice {
    pub fn size(&self) -> usize {
        self.content.size() - self.open_start - self.open_end
    }

    /// Put nodes in it.
    pub(crate) fn insert(&self, at: usize, nodes: &Fragment) -> Result<Option<Self>> {
        let open = (self.open_start + 1, self.open_end + 1);
        let content = insert_into(&self.content, at + self.open_start, nodes, open, None)?;
        Ok(content.map(|content| Self { content, ..*self }))
    }
}

fn insert_into(
    content: &Fragment,
    at: usize,
    nodes: &Fragment,
    (open_start, open_end): (usize, usize),
    parent: Option<&Node>,
) -> Result<Option<Fragment>> {
    let (index, start) = content.find(at)?;
    let child = content.get(index).filter(|child| start != at && !child.is_text());
    let Some(child) = child else {
        if let Some(parent) = parent
            && open_start == 0
            && open_end == 0
            && !parent.can_replace(index, index, nodes.nodes())
        {
            return Ok(None);
        }
        let after = content.cut(at, content.size());
        return Ok(Some(content.cut(0, at).append(nodes).append(&after)));
    };
    let is_last = index + 1 == content.len();
    let open = (
        if index == 0 { open_start.saturating_sub(1) } else { 0 },
        if is_last { open_end.saturating_sub(1) } else { 0 },
    );
    let inner = insert_into(child.content(), at - start - 1, nodes, open, Some(child))?;
    Ok(inner.map(|inner| content.with_node(index, child.with_content(inner))))
}

pub(crate) fn replace(from: &Resolved, to: &Resolved, slice: &Slice) -> Result<Node> {
    if slice.open_start > from.depth() {
        return Err(Error::new("The inserted content is deeper than where it goes."));
    }
    if from.depth() + slice.open_end != to.depth() + slice.open_start {
        return Err(Error::new("The inserted content is not as deep on both sides."));
    }
    replace_outer(from, to, slice, 0)
}

fn replace_outer(from: &Resolved, to: &Resolved, slice: &Slice, depth: usize) -> Result<Node> {
    let index = from.index(depth);
    let node = from.node(depth);
    if index == to.index(depth) && depth < from.depth() - slice.open_start {
        let inner = replace_outer(from, to, slice, depth + 1)?;
        return Ok(node.with_content(node.content().with_node(index, inner)));
    }
    if slice.content.size() == 0 {
        return close(node, replace_two_way(from, to, depth)?);
    }
    let is_flat = slice.open_start == 0 && slice.open_end == 0;
    if is_flat && from.depth() == depth && to.depth() == depth {
        let content = node.content();
        let after = content.cut(to.parent_offset(), content.size());
        return close(
            node,
            content.cut(0, from.parent_offset()).append(&slice.content).append(&after),
        );
    }
    let (start, end) = resolve_slice(slice, from)?;
    close(node, replace_three_way(from, &start, &end, to, depth)?)
}

fn check_join(main: &NodeType, other: &NodeType) -> Result<()> {
    if other.is_compatible(main) {
        Ok(())
    } else {
        Err(Error::new(format!("{} cannot be joined to {}.", other.name, main.name)))
    }
}

fn joined<'a>(before: &'a Resolved, after: &Resolved, depth: usize) -> Result<&'a Node> {
    let node = before.node(depth);
    check_join(node.kind(), after.node(depth).kind())?;
    Ok(node)
}

/// Add the nodes at a depth that are between two positions.
fn add_range(
    start: Option<&Resolved>,
    end: Option<&Resolved>,
    depth: usize,
    nodes: &mut Vec<Node>,
) {
    let Some(node) = end.or(start).map(|at| at.node(depth)) else { return };
    let mut first = 0;
    if let Some(start) = start {
        first = start.index(depth);
        if start.depth() > depth {
            first += 1;
        } else if start.text_offset() > 0 {
            if let Some(node) = start.node_after() {
                push(nodes, node);
            }
            first += 1;
        }
    }
    let last = end.map_or(node.children().len(), |end| end.index(depth));
    for node in node.children().get(first..last).unwrap_or(&[]) {
        push(nodes, node.clone());
    }
    if let Some(end) = end
        && end.depth() == depth
        && end.text_offset() > 0
        && let Some(node) = end.node_before()
    {
        push(nodes, node);
    }
}

fn close(node: &Node, content: Fragment) -> Result<Node> {
    if !node.kind().is_valid_content(&content) {
        return Err(Error::new(format!("{} cannot hold that.", node.name())));
    }
    Ok(node.with_content(content))
}

fn replace_three_way(
    from: &Resolved,
    start: &Resolved,
    end: &Resolved,
    to: &Resolved,
    depth: usize,
) -> Result<Fragment> {
    let inner = depth + 1;
    let open_start = if from.depth() > depth { Some(joined(from, start, inner)?) } else { None };
    let open_end = if to.depth() > depth { Some(joined(end, to, inner)?) } else { None };
    let mut nodes = Vec::new();
    add_range(None, Some(from), depth, &mut nodes);
    match (open_start, open_end) {
        (Some(open_start), Some(open_end)) if start.index(depth) == end.index(depth) => {
            check_join(open_start.kind(), open_end.kind())?;
            let content = replace_three_way(from, start, end, to, inner)?;
            push(&mut nodes, close(open_start, content)?);
        }
        _ => {
            if let Some(open) = open_start {
                push(&mut nodes, close(open, replace_two_way(from, start, inner)?)?);
            }
            add_range(Some(start), Some(end), depth, &mut nodes);
            if let Some(open) = open_end {
                push(&mut nodes, close(open, replace_two_way(end, to, inner)?)?);
            }
        }
    }
    add_range(Some(to), None, depth, &mut nodes);
    Ok(Fragment::new(nodes))
}

fn replace_two_way(from: &Resolved, to: &Resolved, depth: usize) -> Result<Fragment> {
    let mut nodes = Vec::new();
    add_range(None, Some(from), depth, &mut nodes);
    if from.depth() > depth {
        let node = joined(from, to, depth + 1)?;
        push(&mut nodes, close(node, replace_two_way(from, to, depth + 1)?)?);
    }
    add_range(Some(to), None, depth, &mut nodes);
    Ok(Fragment::new(nodes))
}

/// The start and end of a slice, in nodes like those around `along`.
fn resolve_slice(slice: &Slice, along: &Resolved) -> Result<(Resolved, Resolved)> {
    let extra = along.depth() - slice.open_start;
    let mut node = along.node(extra).with_content(slice.content.clone());
    for depth in (0..extra).rev() {
        node = along.node(depth).with_content(node.into());
    }
    let end = node.content().size() - slice.open_end - extra;
    Ok((node.resolve(slice.open_start + extra)?, node.resolve(end)?))
}
