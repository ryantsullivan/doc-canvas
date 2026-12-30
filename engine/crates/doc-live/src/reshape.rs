//! A new draft of a whole document, as a few changes that each stand alone: one for a section that is
//! rewritten, added or taken out. Blocks that the draft keeps are named, not written again.

use crate::diff::{Prefer, hunks, matches};
use crate::edits::{Range, carry_comments, comments_in, pairs_by_likeness, replace_blocks_only};
use crate::{Result, Suggestion};
use doc_model::{Node, Transform};
use std::ops;

/// A block of the draft.
#[derive(Clone, Debug)]
pub enum Drafted {
    /// The block with this place in the document, as it is.
    Kept(usize),
    New(Node),
}

/// Blocks next to each other in the document, and those that come for them.
#[derive(Clone, Debug, PartialEq)]
pub struct Piece {
    pub old: ops::Range<usize>,
    pub new: Vec<Node>,
}

/// What belongs together: a section, or several between which something moves.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reshaped {
    /// In the order of the document.
    pub pieces: Vec<Piece>,
    /// The headings of the sections, in the draft or else in the document. It is empty for text before the
    /// first heading.
    pub titles: Vec<String>,
}

/// A step from the document to the draft.
#[derive(Clone, Copy)]
struct Step {
    old: Option<usize>,
    new: Option<usize>,
    section: usize,
}

fn is_heading(node: &Node) -> bool {
    node.name() == "heading"
}

fn text_of(node: &Node) -> String {
    node.text_between(0, node.content().size(), " ", " ")
}

/// The longest run of kept blocks that are in the same order in both: `(old, new)`.
fn in_order(kept: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let mut best: Vec<(usize, Option<usize>)> = Vec::with_capacity(kept.len());
    for (at, (old, _)) in kept.iter().enumerate() {
        let before = (0..at).filter(|before| kept[*before].0 < *old);
        let last = before.max_by_key(|before| (best[*before].0, *before));
        best.push((last.map_or(1, |last| best[last].0 + 1), last));
    }
    let mut at = (0..kept.len()).max_by_key(|at| best[*at].0);
    let mut run = Vec::new();
    while let Some(place) = at {
        run.push(kept[place]);
        at = best[place].1;
    }
    run.reverse();
    run
}

/// Which blocks become which between those that are paired already.
fn pair_between(
    pairs: &mut Vec<(usize, usize)>,
    (old, new): (&[Node], &[Node]),
    is_free: impl Fn(Option<usize>, Option<usize>) -> bool,
    pair: impl Fn(&[(usize, Node)], &[Node]) -> Vec<(usize, usize)>,
) {
    let mut found = Vec::new();
    for gap in hunks(pairs, old.len(), new.len()) {
        let olds: Vec<_> = gap.old.filter(|at| is_free(Some(*at), None)).collect();
        let news: Vec<_> = gap.new.filter(|at| is_free(None, Some(*at))).collect();
        if olds.is_empty() || news.is_empty() {
            continue;
        }
        let left: Vec<_> = olds.iter().map(|at| (*at, old[*at].clone())).collect();
        let right: Vec<_> = news.iter().map(|at| new[*at].clone()).collect();
        found.extend(pair(&left, &right).into_iter().map(|(i, j)| (olds[i], news[j])));
    }
    pairs.extend(found);
    pairs.sort_unstable();
}

/// How to make the draft from the blocks of a document, in as many parts as can be decided one by one.
pub fn plan_draft(old: &[Node], draft: &[Drafted], plain: impl Fn(&Node) -> Node) -> Vec<Reshaped> {
    let old: Vec<Node> = old.iter().map(plain).collect();
    let new = draft.iter().map(|block| match block {
        Drafted::Kept(at) => old[*at].clone(),
        Drafted::New(node) => node.clone(),
    });
    let new: Vec<Node> = new.collect();
    let kept = draft.iter().enumerate().filter_map(|(at, block)| match block {
        Drafted::Kept(old) => Some((*old, at)),
        Drafted::New(_) => None,
    });
    let kept: Vec<_> = kept.collect();
    let mut pairs = in_order(&kept);
    let moved: Vec<_> = kept.into_iter().filter(|pair| !pairs.contains(pair)).collect();
    let is_free = |i: Option<usize>, j: Option<usize>| {
        !moved.iter().any(|(old, new)| Some(*old) == i || Some(*new) == j)
    };
    let is_title = |i: Option<usize>, j: Option<usize>| {
        is_free(i, j) && i.map(|i| &old[i]).or(j.map(|j| &new[j])).is_some_and(is_heading)
    };
    let same = |old: &[(usize, Node)], new: &[Node]| {
        let old: Vec<_> = old.iter().map(|(_, node)| node.clone()).collect();
        matches(&old, new, Prefer::New)
    };
    pair_between(&mut pairs, (&old, &new), is_title, same);
    pair_between(&mut pairs, (&old, &new), is_title, pairs_by_likeness);
    pair_between(&mut pairs, (&old, &new), is_free, same);
    pair_between(&mut pairs, (&old, &new), is_free, pairs_by_likeness);

    // The steps in order. Between two pairs, what ends the section comes before those that go or come whole.
    let mut steps: Vec<Step> = Vec::new();
    let mut section = 0;
    let mut add = |i: Option<usize>, j: Option<usize>| {
        let node = j.map(|j| &new[j]).or(i.map(|i| &old[i]));
        section += usize::from(node.is_some_and(is_heading));
        steps.push(Step { old: i, new: j, section });
    };
    let (mut i, mut j) = (0, 0);
    for (next_i, next_j) in pairs.iter().copied().chain([(old.len(), new.len())]) {
        let end = |list: &[Node], from: usize, to: usize| {
            (from..to).find(|at| is_heading(&list[*at])).unwrap_or(to)
        };
        let (old_end, new_end) = (end(&old, i, next_i), end(&new, j, next_j));
        (i..old_end).for_each(|at| add(Some(at), None));
        (j..new_end).for_each(|at| add(None, Some(at)));
        (old_end..next_i).for_each(|at| add(Some(at), None));
        (new_end..next_j).for_each(|at| add(None, Some(at)));
        if next_i < old.len() && next_j < new.len() {
            add(Some(next_i), Some(next_j));
        }
        (i, j) = (next_i + 1, next_j + 1);
    }

    // Sections between which a block moves are decided together.
    let mut with: Vec<usize> = (0..=section).collect();
    let section_of = |is: &dyn Fn(&Step) -> bool| steps.iter().find(|step| is(step));
    for (i, j) in &moved {
        let from = section_of(&|step| step.old == Some(*i)).map_or(0, |step| with[step.section]);
        let to = section_of(&|step| step.new == Some(*j)).map_or(0, |step| with[step.section]);
        let first = from.min(to);
        with.iter_mut().filter(|one| [from, to].contains(*one)).for_each(|one| *one = first);
    }

    // New sections next to each other go together when one of them does, so that they keep their order.
    let is_new = |section: usize| {
        let mut of = steps.iter().filter(|step| step.section == section).peekable();
        of.peek().is_some() && of.all(|step| step.old.is_none())
    };
    for section in 1..with.len() {
        let (one, other) = (with[section - 1], with[section]);
        let is_joined = |one: usize| with.iter().filter(|with| **with == one).count() > 1;
        if one != other
            && is_new(section - 1)
            && is_new(section)
            && (is_joined(one) || is_joined(other))
        {
            let first = one.min(other);
            with.iter_mut()
                .filter(|with| [one, other].contains(*with))
                .for_each(|with| *with = first);
        }
    }

    let mut parts: Vec<(usize, Reshaped)> = Vec::new();
    let mut done = 0;
    for (section, together) in with.iter().enumerate() {
        let of: Vec<_> = steps.iter().filter(|step| step.section == section).collect();
        let olds: Vec<_> = of.iter().filter_map(|step| step.old).collect();
        let news: Vec<_> = of.iter().filter_map(|step| step.new).collect();
        let start = done;
        done += olds.len();
        let is_same = olds.len() == news.len()
            && of
                .iter()
                .all(|step| matches!((step.old, step.new), (Some(i), Some(j)) if old[i] == new[j]));
        if is_same {
            continue;
        }
        let piece =
            Piece { old: start..done, new: news.iter().map(|at| new[*at].clone()).collect() };
        let title = news.iter().map(|at| &new[*at]).chain(olds.iter().map(|at| &old[*at]));
        let title = title.filter(|node| is_heading(node)).map(text_of).next().unwrap_or_default();
        match parts.iter_mut().find(|(known, _)| known == together) {
            Some((_, part)) => {
                part.pieces.push(piece);
                part.titles.push(title);
            }
            None => parts.push((*together, Reshaped { pieces: vec![piece], titles: vec![title] })),
        }
    }
    parts.into_iter().map(|(_, part)| part).collect()
}

/// Make one part of a draft. `ranges` are where the blocks of its pieces are now, in order.
pub fn reshape(
    tr: &mut Transform,
    pieces: &[(Range, Vec<Node>)],
    by: Option<&Suggestion>,
) -> Result<usize> {
    let comments: Vec<_> =
        pieces.iter().flat_map(|(range, _)| comments_in(&tr.doc, *range)).collect();
    let mut changes = 0;
    for (range, blocks) in pieces.iter().rev() {
        changes += replace_blocks_only(tr, *range, blocks, by)?;
    }
    let all = Range { from: 0, to: tr.doc.content().size() };
    carry_comments(tr, all, &comments)?;
    Ok(changes)
}
