//! Makes content fit where it goes: it opens and closes nodes, wraps what needs to be in something
//! else, and leaves out what has no place. It follows `replace.js` of `prosemirror-transform`.

use crate::attrs::Attrs;
use crate::content::Match;
use crate::fragment::Fragment;
use crate::node::Node;
use crate::resolve::Resolved;
use crate::schema::NodeType;
use crate::slice::Slice;
use crate::transform::Step;
use crate::{Error, Result};

/// The step that replaces a part with a slice; `None` when nothing would change.
pub(crate) fn fit(doc: &Node, from: usize, to: usize, slice: Slice) -> Result<Option<Step>> {
    if from == to && slice.size() == 0 {
        return Ok(None);
    }
    if to < from {
        return Err(Error::new("The end of the change is before its start."));
    }
    let (start, end) = (doc.resolve(from)?, doc.resolve(to)?);
    let is_flat = slice.open_start == 0 && slice.open_end == 0;
    if is_flat
        && start.start(start.depth()) == end.start(end.depth())
        && start.parent().can_replace(
            start.index(start.depth()),
            end.index(end.depth()),
            slice.content.nodes(),
        )
    {
        return Ok(Some(Step::Replace { from, to, slice }));
    }
    let fitter = Fitter::new(doc, start, end, slice)?;
    fitter.fit()
}

/// A node that is open where the content goes, and what can follow in it.
#[derive(Clone, Copy)]
struct Open {
    kind: &'static NodeType,
    at: Match,
}

struct Fitter<'a> {
    doc: &'a Node,
    from: Resolved,
    to: Resolved,
    /// What has no place yet.
    rest: Slice,
    /// From the outside in.
    open: Vec<Open>,
    /// What has a place, with everything around it.
    placed: Fragment,
}

/// A place for some of what is left.
struct Place {
    /// How deep in what is left the nodes are.
    slice_depth: usize,
    /// How deep the node is that they go in.
    depth: usize,
    /// What they are in.
    parent: Option<Node>,
    /// The nodes to put before them.
    before: Fragment,
    /// The nodes to put around them.
    around: Vec<&'static NodeType>,
}

/// Where the content meets what comes after it.
struct Close {
    depth: usize,
    /// The nodes to put in between.
    fill: Fragment,
    to: Resolved,
}

impl<'a> Fitter<'a> {
    fn new(doc: &'a Node, from: Resolved, to: Resolved, rest: Slice) -> Result<Self> {
        let open = (0..=from.depth()).map(|depth| {
            let node = from.node(depth);
            Ok(Open { kind: node.kind(), at: match_at(node, from.index_after(depth))? })
        });
        let open = open.collect::<Result<_>>()?;
        let placed = (1..=from.depth())
            .rev()
            .fold(Fragment::default(), |inner, depth| from.node(depth).with_content(inner).into());
        Ok(Self { doc, from, to, rest, open, placed })
    }

    fn depth(&self) -> usize {
        self.open.len() - 1
    }

    fn fit(mut self) -> Result<Option<Step>> {
        while self.rest.size() > 0 {
            match self.find_place() {
                Some(place) => self.place(place)?,
                None => {
                    if !self.open_more() {
                        self.drop_node();
                    }
                }
            }
        }
        // When the end is in text, and what follows does not fit in what is open there, the text is
        // moved.
        let moved = self.text_to_move();
        let placed_size = self.placed.size() - self.depth() - self.from.depth();
        let end = match moved {
            Some(at) => self.doc.resolve(at)?,
            None => self.to.clone(),
        };
        let Some(end) = self.close(end)? else { return Ok(None) };
        let mut content = self.placed;
        let (mut open_start, mut open_end) = (self.from.depth(), end.depth());
        while open_start > 0
            && open_end > 0
            && let [only] = content.nodes()
        {
            content = only.content().clone();
            open_start -= 1;
            open_end -= 1;
        }
        let slice = Slice { content, open_start, open_end };
        let from = self.from.at;
        if let Some(to) = moved {
            let gap = (self.to.at, self.to.end(self.to.depth()));
            return Ok(Some(Step::ReplaceAround { from, to, gap, slice, insert: placed_size }));
        }
        let changes = slice.size() > 0 || from != self.to.at;
        Ok(changes.then_some(Step::Replace { from, to: end.at, slice }))
    }

    fn find_place(&self) -> Option<Place> {
        let mut start_depth = self.rest.open_start;
        let mut open_end = self.rest.open_end;
        let mut current = &self.rest.content;
        for depth in 0..start_depth {
            let node = current.first()?;
            if current.len() > 1 {
                open_end = 0;
            }
            if node.kind().is_isolating && open_end <= depth {
                start_depth = depth;
                break;
            }
            current = node.content();
        }
        // Only when nothing fits as it is, try to put something around it.
        for wraps in [false, true] {
            let deepest = if wraps { self.rest.open_start } else { start_depth };
            for slice_depth in (0..=deepest).rev() {
                let parent = match slice_depth.checked_sub(1) {
                    Some(outer) => content_at(&self.rest.content, outer).first(),
                    None => None,
                };
                let nodes = parent.map_or(&self.rest.content, Node::content);
                for depth in (0..self.open.len()).rev() {
                    let Open { kind, at } = self.open[depth];
                    let place = |before, around| Place {
                        slice_depth,
                        depth,
                        parent: parent.cloned(),
                        before,
                        around,
                    };
                    match nodes.first() {
                        Some(first) if !wraps => {
                            if at.after(first.kind()).is_some() {
                                return Some(place(Fragment::default(), Vec::new()));
                            }
                            if let Some(before) = at.fill_before(std::slice::from_ref(first), false)
                            {
                                return Some(place(before, Vec::new()));
                            }
                        }
                        Some(first) => {
                            if let Some(around) = at.wrapping(first.kind()) {
                                return Some(place(Fragment::default(), around));
                            }
                        }
                        None if !wraps && parent.is_some_and(|p| kind.is_compatible(p.kind())) => {
                            return Some(place(Fragment::default(), Vec::new()));
                        }
                        None => {}
                    }
                    if parent.is_some_and(|parent| at.after(parent.kind()).is_some()) {
                        break;
                    }
                }
            }
        }
        None
    }

    fn open_more(&mut self) -> bool {
        let Slice { content, open_start, open_end } = &self.rest;
        if max_open(content, Fragment::first) <= *open_start {
            return false;
        }
        let more = self.rest.size() > 1 && max_open(content, Fragment::last) > *open_end;
        self.rest.open_end += usize::from(more);
        self.rest.open_start += 1;
        true
    }

    fn drop_node(&mut self) {
        let Slice { content, open_start, open_end } = &self.rest;
        let inner = content_at(content, *open_start);
        self.rest = if inner.len() <= 1 && *open_start > 0 {
            let outer = open_start - 1;
            let is_open_at_end = content.size() - open_start <= open_start + inner.size();
            Slice {
                content: drop_first(content, outer, 1),
                open_start: outer,
                open_end: if is_open_at_end { outer } else { *open_end },
            }
        } else {
            Slice { content: drop_first(content, *open_start, 1), ..self.rest }
        };
    }

    fn place(&mut self, place: Place) -> Result<()> {
        let Place { slice_depth, depth, parent, before, around } = place;
        while self.depth() > depth {
            self.close_node()?;
        }
        for kind in around {
            self.open_node(kind, kind.defaults.clone(), Fragment::default());
        }
        let slice = std::mem::take(&mut self.rest);
        let nodes = parent.as_ref().map_or(&slice.content, Node::content);
        let open_start = slice.open_start - slice_depth;
        let Open { kind, mut at } = self.open[depth];
        let mut added: Vec<Node> = before.nodes().to_vec();
        at = at.after_all(&added).ok_or_else(misfit)?;
        // How many of the last nodes stay open; none when it is not above 0.
        let mut open_end = (nodes.size() + slice_depth) as isize
            - (slice.content.size() - slice.open_end) as isize;
        let mut taken = 0;
        while let Some(next) = nodes.get(taken) {
            let Some(after) = at.after(next.kind()) else { break };
            taken += 1;
            // An open node with nothing in it is left out.
            if taken > 1 || open_start == 0 || next.content().size() > 0 {
                at = after;
                let marks = if kind.allows_marks { next.marks().to_vec() } else { Vec::new() };
                added.push(close_start(
                    &next.with_marks(marks),
                    if taken == 1 { open_start } else { 0 },
                    if taken == nodes.len() { open_end } else { -1 },
                )?);
            }
        }
        let is_all = taken == nodes.len();
        if !is_all {
            open_end = -1;
        }
        let last = added.last().cloned();
        self.placed = add_at(&self.placed, depth, &Fragment::from_nodes(added));
        self.open[depth].at = at;
        let is_like_open = parent
            .is_some_and(|parent| self.open.last().is_some_and(|open| open.kind == parent.kind()));
        if is_all && open_end < 0 && is_like_open && self.open.len() > 1 {
            self.close_node()?;
        }
        let mut current = last;
        for _ in 0..open_end {
            let Some(node) = current else { break };
            self.open.push(Open { kind: node.kind(), at: match_at(&node, node.children().len())? });
            current = node.content().last().cloned();
        }
        self.rest = if !is_all {
            Slice {
                content: drop_first(&slice.content, slice_depth, taken),
                open_start: slice_depth,
                open_end: slice.open_end,
            }
        } else if let Some(outer) = slice_depth.checked_sub(1) {
            Slice {
                content: drop_first(&slice.content, outer, 1),
                open_start: outer,
                open_end: if open_end < 0 { slice.open_end } else { outer },
            }
        } else {
            Slice::default()
        };
        Ok(())
    }

    fn text_to_move(&self) -> Option<usize> {
        let to = &self.to;
        let top = self.open.last()?;
        if !to.parent().is_textblock()
            || !top.kind.is_textblock()
            || fill_after(to, to.depth(), *top, false).is_none()
            || (to.depth() == self.depth()
                && self.close_level(to).is_some_and(|close| close.depth == self.depth()))
        {
            return None;
        }
        let mut depth = to.depth();
        let mut after = to.after(depth);
        while depth > 1 {
            depth -= 1;
            if after != to.end(depth) {
                break;
            }
            after += 1;
        }
        Some(after)
    }

    fn close_level(&self, to: &Resolved) -> Option<Close> {
        (0..=self.depth().min(to.depth())).rev().find_map(|depth| {
            let drops_inner =
                depth < to.depth() && to.end(depth + 1) == to.at + (to.depth() - (depth + 1));
            let fill = fill_after(to, depth, self.open[depth], drops_inner)?;
            let fits_outside = (0..depth).rev().all(|outer| {
                fill_after(to, outer, self.open[outer], true).is_some_and(|fill| fill.is_empty())
            });
            if !fits_outside {
                return None;
            }
            let to =
                if drops_inner { self.doc.resolve(to.after(depth + 1)).ok()? } else { to.clone() };
            Some(Close { depth, fill, to })
        })
    }

    fn close(&mut self, to: Resolved) -> Result<Option<Resolved>> {
        let Some(Close { depth, fill, to }) = self.close_level(&to) else { return Ok(None) };
        while self.depth() > depth {
            self.close_node()?;
        }
        if !fill.is_empty() {
            self.placed = add_at(&self.placed, depth, &fill);
        }
        for depth in depth + 1..=to.depth() {
            let node = to.node(depth);
            let rest = node.children().get(to.index(depth)..).unwrap_or(&[]);
            // Whether what comes out of this is right is seen when the step is made.
            let fill = node.kind().content().fill_before(rest, true).unwrap_or_default();
            self.open_node(node.kind(), node.attrs().clone(), fill);
        }
        Ok(Some(to))
    }

    fn open_node(&mut self, kind: &'static NodeType, attrs: Attrs, content: Fragment) {
        let depth = self.depth();
        let top = &mut self.open[depth];
        top.at = top.at.after(kind).unwrap_or(top.at);
        let node = Node::with_kind(kind, attrs, content, Vec::new());
        self.placed = add_at(&self.placed, depth, &node.into());
        self.open.push(Open { kind, at: kind.content() });
    }

    fn close_node(&mut self) -> Result<()> {
        let open = self.open.pop().ok_or_else(misfit)?;
        let fill = open.at.fill_before(&[], true).ok_or_else(misfit)?;
        if !fill.is_empty() {
            self.placed = add_at(&self.placed, self.open.len(), &fill);
        }
        Ok(())
    }
}

fn misfit() -> Error {
    Error::new("The content does not fit there.")
}

fn match_at(node: &Node, index: usize) -> Result<Match> {
    let before = node.children().get(..index);
    before.and_then(|before| node.kind().content().after_all(before)).ok_or_else(misfit)
}

/// Leave out the first nodes at a depth.
fn drop_first(content: &Fragment, depth: usize, count: usize) -> Fragment {
    match (depth.checked_sub(1), content.first()) {
        (Some(inner), Some(first)) => {
            content.with_node(0, first.with_content(drop_first(first.content(), inner, count)))
        }
        _ => content.cut_nodes(count, content.len()),
    }
}

/// Add nodes at the end, at a depth.
fn add_at(content: &Fragment, depth: usize, nodes: &Fragment) -> Fragment {
    match (depth.checked_sub(1), content.last()) {
        (Some(inner), Some(last)) => {
            let last = last.with_content(add_at(last.content(), inner, nodes));
            content.with_node(content.len() - 1, last)
        }
        _ => content.append(nodes),
    }
}

fn content_at(content: &Fragment, depth: usize) -> &Fragment {
    (0..depth).fold(content, |content, _| content.first().map_or(content, Node::content))
}

/// Give nodes that were cut open at the start what they need there.
fn close_start(node: &Node, open_start: usize, open_end: isize) -> Result<Node> {
    if open_start == 0 {
        return Ok(node.clone());
    }
    let mut content = node.content().clone();
    if open_start > 1
        && let Some(first) = content.first()
    {
        let open_end = if content.len() == 1 { open_end - 1 } else { 0 };
        content = content.with_node(0, close_start(first, open_start - 1, open_end)?);
    }
    let start = node.kind().content();
    let before = start.fill_before(content.nodes(), false).ok_or_else(misfit)?;
    content = before.append(&content);
    if open_end <= 0 {
        let end = start.after_all(content.nodes()).ok_or_else(misfit)?;
        content = content.append(&end.fill_before(&[], true).ok_or_else(misfit)?);
    }
    Ok(node.with_content(content))
}

/// The nodes to put between what is open and what comes after `to` at a depth, when that can follow.
fn fill_after(to: &Resolved, depth: usize, open: Open, after: bool) -> Option<Fragment> {
    let node = to.node(depth);
    let index = if after { to.index_after(depth) } else { to.index(depth) };
    let rest = node.children().get(index..)?;
    if rest.is_empty() && !open.kind.is_compatible(node.kind()) {
        return None;
    }
    let fill = open.at.fill_before(rest, true)?;
    rest.iter().all(|node| open.kind.allows_marks_of(node)).then_some(fill)
}

fn max_open(content: &Fragment, side: fn(&Fragment) -> Option<&Node>) -> usize {
    let mut content = content;
    let mut count = 0;
    while let Some(node) = side(content).filter(|node| !node.is_leaf()) {
        content = node.content();
        count += 1;
    }
    count
}
