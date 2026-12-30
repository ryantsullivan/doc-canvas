//! Changes to a document, one step at a time. It follows `prosemirror-transform`.

use crate::attrs::Attrs;
use crate::fit::fit;
use crate::fragment::{Fragment, Visit};
use crate::mapping::{Mapping, StepMap};
use crate::mark::Mark;
use crate::node::Node;
use crate::slice::Slice;
use crate::{Error, Result};

pub(crate) enum Step {
    Replace {
        from: usize,
        to: usize,
        slice: Slice,
    },
    /// Replace what is around a part that stays.
    ReplaceAround {
        from: usize,
        to: usize,
        /// The part that stays.
        gap: (usize, usize),
        slice: Slice,
        /// Where in the slice that part goes.
        insert: usize,
    },
}

impl Step {
    fn apply(&self, doc: &Node) -> Result<Node> {
        match self {
            Step::Replace { from, to, slice } => doc.replace(*from, *to, slice),
            Step::ReplaceAround { from, to, gap, slice, insert } => {
                let stays = doc.slice(gap.0, gap.1)?;
                if stays.open_start > 0 || stays.open_end > 0 {
                    return Err(Error::new("What stays is not whole."));
                }
                let slice = slice.insert(*insert, &stays.content)?;
                let slice = slice.ok_or_else(|| Error::new("What stays has no place."))?;
                doc.replace(*from, *to, &slice)
            }
        }
    }

    fn map(&self) -> StepMap {
        let ranges = match self {
            Step::Replace { from, to, slice } => vec![(*from, to - from, slice.size())],
            Step::ReplaceAround { from, to, gap, slice, insert } => {
                vec![(*from, gap.0 - from, *insert), (gap.1, to - gap.1, slice.size() - insert)]
            }
        };
        StepMap { ranges, is_inverted: false }
    }
}

/// A document that is being changed.
#[derive(Clone, Debug)]
pub struct Transform {
    pub doc: Node,
    pub mapping: Mapping,
}

impl Transform {
    pub fn new(doc: Node) -> Self {
        Self { doc, mapping: Mapping::default() }
    }

    fn step(&mut self, step: &Step) -> Result<()> {
        self.doc = step.apply(&self.doc)?;
        self.mapping.0.push(step.map());
        Ok(())
    }

    /// Replace a part. When the slice does not fit there as it is, it is made to fit, and what has no
    /// place is left out.
    pub fn replace(&mut self, from: usize, to: usize, slice: Slice) -> Result<()> {
        match fit(&self.doc, from, to, slice)? {
            Some(step) => self.step(&step),
            None => Ok(()),
        }
    }

    pub fn replace_with(&mut self, from: usize, to: usize, nodes: Fragment) -> Result<()> {
        self.replace(from, to, nodes.into())
    }

    pub fn insert(&mut self, at: usize, nodes: Fragment) -> Result<()> {
        self.replace_with(at, at, nodes)
    }

    pub fn delete(&mut self, from: usize, to: usize) -> Result<()> {
        self.replace(from, to, Slice::default())
    }

    /// Give the node at a position other attributes.
    pub fn set_attrs(&mut self, at: usize, attrs: Attrs) -> Result<()> {
        let node = self.doc.node_at(at).ok_or_else(|| Error::outside(at))?;
        let end = at + node.size();
        let is_leaf = node.is_leaf();
        let changed = node.with_attrs(attrs);
        if is_leaf {
            return self.replace_with(at, end, changed.into());
        }
        if !node.kind().is_valid_content(node.content()) {
            return Err(Error::new(format!("{} cannot hold that.", node.name())));
        }
        let slice = Fragment::from(changed.with_content(Fragment::default())).into();
        let gap = (at + 1, end - 1);
        self.step(&Step::ReplaceAround { from: at, to: end, gap, slice, insert: 1 })
    }

    /// Put a mark on everything inline between two positions that can have it.
    pub fn add_mark(&mut self, from: usize, to: usize, mark: &Mark) -> Result<()> {
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        self.doc.visit_between(from, to, |visit| {
            let Visit { node, at, parent, .. } = visit;
            let can_have = parent.kind().allows_marks && !node.marks().contains(mark);
            if node.is_inline() && can_have {
                let (start, end) = (at.max(from), visit.end().min(to));
                match ranges.last_mut() {
                    Some(last) if last.1 == start => last.1 = end,
                    _ => ranges.push((start, end)),
                }
            }
            true
        });
        for (from, to) in ranges {
            self.change_marks(from, to, &|node, parent| {
                parent.kind().allows_marks.then(|| mark.add_to(node.marks()))
            })?;
        }
        Ok(())
    }

    /// Take the marks that `is_removed` picks off everything between two positions.
    pub fn remove_marks(
        &mut self,
        from: usize,
        to: usize,
        is_removed: impl Fn(&Mark) -> bool,
    ) -> Result<()> {
        // For each mark, the last inline node that has it, and the part with it so far.
        let mut found: Vec<(Mark, usize, (usize, usize))> = Vec::new();
        let mut number = 0;
        self.doc.visit_between(from, to, |visit| {
            let Visit { node, at, .. } = visit;
            if !node.is_inline() {
                return true;
            }
            number += 1;
            let end = visit.end().min(to);
            for mark in node.marks().iter().filter(|mark| is_removed(mark)) {
                let is_same =
                    |(other, last, _): &&mut (Mark, usize, _)| *last + 1 == number && other == mark;
                match found.iter_mut().rfind(is_same) {
                    Some((_, last, range)) => {
                        *last = number;
                        range.1 = end;
                    }
                    None => found.push((mark.clone(), number, (at.max(from), end))),
                }
            }
            true
        });
        for (mark, _, (from, to)) in found {
            self.change_marks(from, to, &|node, _| {
                Some(node.marks().iter().filter(|other| **other != mark).cloned().collect())
            })?;
        }
        Ok(())
    }

    /// Give everything inline between two positions other marks.
    fn change_marks(
        &mut self,
        from: usize,
        to: usize,
        change: &dyn Fn(&Node, &Node) -> Option<Vec<Mark>>,
    ) -> Result<()> {
        fn changed(
            nodes: &Fragment,
            parent: &Node,
            change: &dyn Fn(&Node, &Node) -> Option<Vec<Mark>>,
        ) -> Fragment {
            let nodes = nodes.nodes().iter().map(|node| {
                if node.is_inline() {
                    change(node, parent)
                        .map_or_else(|| node.clone(), |marks| node.with_marks(marks))
                } else if node.content().size() > 0 {
                    node.with_content(changed(node.content(), node, change))
                } else {
                    node.clone()
                }
            });
            Fragment::from_nodes(nodes.collect())
        }
        let old = self.doc.slice(from, to)?;
        let start = self.doc.resolve(from)?;
        let parent = start.node(start.shared_depth(to));
        let slice = Slice { content: changed(&old.content, parent, change), ..old };
        self.doc = self.doc.replace(from, to, &slice)?;
        // Nothing moves.
        self.mapping.0.push(StepMap::default());
        Ok(())
    }
}
