//! Suggestions in a document. A suggestion is everything that has its id: text with a
//! `suggestionInsert` or a `suggestionDelete` mark, and blocks that cannot have marks, such as code and
//! images, with a `suggestion` attribute.

use crate::sidecar::Suggestion;
use doc_model::{Attrs, Fragment, Mark, Node, Result, Transform, Visit};
use serde_json::{Map, Value};
use std::cmp::Reverse;

const INSERT: &str = "suggestionInsert";
const DELETE: &str = "suggestionDelete";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Insert,
    Delete,
}

impl Kind {
    fn of_mark(mark: &Mark) -> Option<Self> {
        match mark.name() {
            INSERT => Some(Self::Insert),
            DELETE => Some(Self::Delete),
            _ => None,
        }
    }

    fn mark(self) -> &'static str {
        match self {
            Self::Insert => INSERT,
            Self::Delete => DELETE,
        }
    }
}

#[derive(Clone, Debug)]
pub struct SuggestionRange {
    pub id: String,
    pub kind: Kind,
    pub from: usize,
    pub to: usize,
    /// What the mark or the block says of the suggestion.
    pub attrs: Map<String, Value>,
    /// It is a block that has the attribute, not text with marks.
    pub is_block: bool,
}

impl SuggestionRange {
    pub fn text(&self, name: &str) -> &str {
        self.attrs.get(name).and_then(Value::as_str).unwrap_or("")
    }
}

/// Whether a block has the attribute instead of marks.
pub(crate) fn has_attribute(node: &Node) -> bool {
    node.attrs().has("suggestion")
}

/// The suggestion of a block that has the attribute.
pub(crate) fn of_block(node: &Node) -> Option<(Kind, &Map<String, Value>)> {
    let attrs = node.attrs().get("suggestion")?.as_object()?;
    let is_insert = attrs.get("kind").is_some_and(|kind| kind == "insert");
    Some((if is_insert { Kind::Insert } else { Kind::Delete }, attrs))
}

/// Everything that is suggested, in the order of the document. Text next to each other is one range.
pub fn suggestion_ranges(doc: &Node) -> Vec<SuggestionRange> {
    let mut ranges: Vec<SuggestionRange> = Vec::new();
    doc.visit(|visit| {
        let Visit { node, at, .. } = visit;
        let mut add = |kind: Kind, attrs: &Map<String, Value>, is_block: bool| {
            let id = attrs.get("id").and_then(Value::as_str).unwrap_or("");
            let is_next = |last: &&mut SuggestionRange| {
                !is_block && !last.is_block && last.id == id && last.kind == kind && last.to == at
            };
            match ranges.last_mut().filter(is_next) {
                Some(last) => last.to = visit.end(),
                None => ranges.push(SuggestionRange {
                    id: id.into(),
                    kind,
                    from: at,
                    to: visit.end(),
                    attrs: attrs.clone(),
                    is_block,
                }),
            }
        };
        if has_attribute(node) {
            if let Some((kind, attrs)) = of_block(node) {
                add(kind, attrs, true);
            }
            return false;
        }
        for mark in node.marks().iter().filter(|_| node.is_inline()) {
            if let Some(kind) = Kind::of_mark(mark) {
                add(kind, mark.attrs().map(), false);
            }
        }
        !node.is_inline()
    });
    ranges
}

/// A suggestion as it is listed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Summary {
    pub id: String,
    pub author: String,
    pub reason: String,
    pub inserted: String,
    pub deleted: String,
    /// Where the first range starts.
    pub from: usize,
    pub to: usize,
}

pub fn list_suggestions(doc: &Node) -> Vec<Summary> {
    let mut list: Vec<Summary> = Vec::new();
    // What stands before the next text of each side: the suggestion may leave out what is between.
    let mut gaps: Vec<[&str; 2]> = Vec::new();
    for range in suggestion_ranges(doc) {
        let index = list.iter().position(|summary| summary.id == range.id).unwrap_or_else(|| {
            list.push(Summary {
                id: range.id.clone(),
                author: range.text("author").into(),
                reason: range.text("reason").into(),
                inserted: String::new(),
                deleted: String::new(),
                from: range.from,
                to: range.to,
            });
            gaps.push([""; 2]);
            list.len() - 1
        });
        let text = match doc.node_at(range.from) {
            Some(node) if range.is_block => match node.all_text() {
                text if text.is_empty() => format!("[{}]", node.name()),
                text => text,
            },
            _ => doc.text_between(range.from, range.to, "\n", " "),
        };
        let summary = &mut list[index];
        if range.is_block {
            gaps[index] = ["\n"; 2];
        } else if range.from > summary.to {
            let is_same = doc.text_between(summary.to, range.from, "", " ").is_empty();
            gaps[index] = [if is_same { "\n" } else { " … " }; 2];
        }
        let (side, gap) = match range.kind {
            Kind::Insert => (&mut summary.inserted, &mut gaps[index][0]),
            Kind::Delete => (&mut summary.deleted, &mut gaps[index][1]),
        };
        let gap = std::mem::take(gap);
        if !side.is_empty() {
            side.push_str(gap);
        }
        side.push_str(&text);
        summary.to = summary.to.max(range.to);
    }
    list
}

impl Suggestion {
    fn attrs(&self, kind: Option<Kind>) -> Map<String, Value> {
        let mut attrs = Map::new();
        attrs.insert("id".into(), self.id.clone().into());
        if let Some(kind) = kind {
            let kind = if kind == Kind::Insert { "insert" } else { "delete" };
            attrs.insert("kind".into(), kind.into());
        }
        attrs.insert("author".into(), self.author.key().into());
        attrs.insert("reason".into(), self.reason.clone().into());
        attrs.insert("createdAt".into(), self.created_at.clone().into());
        attrs
    }

    fn mark(&self, kind: Kind) -> Result<Mark> {
        Mark::new(kind.mark(), Some(&self.attrs(None)))
    }

    /// The attributes of a block that this suggests to insert or delete.
    fn on_block(&self, attrs: &Attrs, kind: Kind) -> Attrs {
        attrs.with("suggestion", self.attrs(Some(kind)).into())
    }
}

/// Suggest other inline content for what is between two positions: that is marked as deleted, and the
/// new content goes after it. What the same author had only suggested there goes away.
pub fn suggest_replace(
    tr: &mut Transform,
    from: usize,
    to: usize,
    content: &Fragment,
    by: &Suggestion,
) -> Result<()> {
    let first = tr.mapping.len();
    if to > from {
        suggest_delete(tr, from, to, by)?;
    }
    let at = tr.mapping.after_since(first, to);
    if content.size() > 0 {
        tr.insert(at, proposed(content, by)?)?;
    }
    Ok(())
}

/// Suggest to insert blocks at a position between blocks.
pub fn suggest_insert_blocks(
    tr: &mut Transform,
    at: usize,
    blocks: &Fragment,
    by: &Suggestion,
) -> Result<()> {
    tr.insert(at, proposed(blocks, by)?)
}

/// Suggest to delete everything between two positions. What the same author suggested to insert there
/// is deleted, and the suggestions of others stay as they are.
pub fn suggest_delete(tr: &mut Transform, from: usize, to: usize, by: &Suggestion) -> Result<()> {
    let first = tr.mapping.len();
    delete_own_insertions(tr, from, to, by.author.key())?;
    let from = tr.mapping.after_since(first, from);
    let to = tr.mapping.before_since(first, to);
    if to <= from {
        return Ok(());
    }
    let mut texts = Vec::new();
    let mut blocks = Vec::new();
    tr.doc.visit_between(from, to, |visit| {
        let Visit { node, at, .. } = visit;
        if has_attribute(node) {
            // Only a part of a block cannot be deleted.
            if of_block(node).is_none() {
                blocks.push((at, by.on_block(node.attrs(), Kind::Delete)));
            }
            return false;
        }
        if node.is_inline() && !node.marks().iter().any(|mark| Kind::of_mark(mark).is_some()) {
            texts.push((from.max(at), to.min(visit.end())));
        }
        !node.is_inline()
    });
    let mark = by.mark(Kind::Delete)?;
    for (from, to) in texts {
        tr.add_mark(from, to, &mark)?;
    }
    // From the end backwards, because a block in an invalid place gets what it lacks before it.
    blocks.into_iter().rev().try_for_each(|(at, attrs)| tr.set_attrs(at, attrs))
}

fn delete_own_insertions(tr: &mut Transform, from: usize, to: usize, author: &str) -> Result<()> {
    let is_own = |attrs: &Map<String, Value>| attrs.get("author").is_some_and(|by| by == author);
    let mut ranges = Vec::new();
    tr.doc.visit_between(from, to, |visit| {
        let Visit { node, at, .. } = visit;
        if has_attribute(node) {
            if let Some((Kind::Insert, attrs)) = of_block(node)
                && is_own(attrs)
                && at >= from
                && visit.end() <= to
            {
                ranges.push((at, visit.end()));
            }
            return false;
        }
        let is_own = |mark: &Mark| mark.name() == INSERT && is_own(mark.attrs().map());
        if node.is_inline() && node.marks().iter().any(is_own) {
            ranges.push((from.max(at), to.min(visit.end())));
        }
        true
    });
    ranges.into_iter().rev().try_for_each(|(from, to)| delete(tr, from, to))
}

/// Mark all text in it, and every block without marks, as an insertion.
fn proposed(content: &Fragment, by: &Suggestion) -> Result<Fragment> {
    fn mark_all(nodes: &[Node], mark: &Mark, by: &Suggestion) -> Fragment {
        let nodes = nodes.iter().map(|node| {
            if has_attribute(node) {
                node.with_attrs(by.on_block(node.attrs(), Kind::Insert))
            } else if node.is_inline() {
                node.with_marks(mark.add_to(node.marks()))
            } else {
                node.with_content(mark_all(node.children(), mark, by))
            }
        });
        Fragment::from_nodes(nodes.collect())
    }
    Ok(mark_all(content.nodes(), &by.mark(Kind::Insert)?, by))
}

/// Keep what a suggestion inserts, and delete what it deletes.
pub fn accept_suggestion(tr: &mut Transform, id: &str) -> Result<()> {
    settle(tr, id, true)
}

/// Delete what a suggestion inserts, and keep what it deletes.
pub fn reject_suggestion(tr: &mut Transform, id: &str) -> Result<()> {
    settle(tr, id, false)
}

/// Accept or reject every suggestion, or those of one author.
pub fn settle_all(tr: &mut Transform, accept: bool, author: Option<&str>) -> Result<()> {
    let mut ids: Vec<String> = Vec::new();
    for range in suggestion_ranges(&tr.doc) {
        if author.is_none_or(|author| range.text("author") == author) && !ids.contains(&range.id) {
            ids.push(range.id);
        }
    }
    ids.iter().try_for_each(|id| settle(tr, id, accept))
}

fn settle(tr: &mut Transform, id: &str, accept: bool) -> Result<()> {
    let ranges = suggestion_ranges(&tr.doc).into_iter().filter(|range| range.id == id);
    settle_ranges(tr, ranges.collect(), accept)
}

/// Reject what a suggestion changes between two positions, and leave the rest of it open.
pub(crate) fn reject_part(tr: &mut Transform, id: &str, from: usize, to: usize) -> Result<()> {
    let ranges = suggestion_ranges(&tr.doc).into_iter();
    let ranges = ranges.filter(|range| range.id == id && range.from >= from && range.to <= to);
    settle_ranges(tr, ranges.collect(), false)
}

fn settle_ranges(tr: &mut Transform, ranges: Vec<SuggestionRange>, accept: bool) -> Result<()> {
    let goes = if accept { Kind::Delete } else { Kind::Insert };
    let (mut gone, kept): (Vec<_>, Vec<_>) =
        ranges.into_iter().partition(|range| range.kind == goes);
    let first = tr.mapping.len();
    // What stays comes first, and all of it from the end backwards: a change can move what is after it,
    // also when it only clears an attribute, as a block in an invalid place gets what it lacks.
    for range in kept.into_iter().rev() {
        if !range.is_block {
            tr.remove_marks(range.from, range.to, |mark| mark.name() == range.kind.mark())?;
        } else if let Some(node) = tr.doc.node_at(range.from) {
            let attrs = node.attrs().with("suggestion", Value::Null);
            tr.set_attrs(range.from, attrs)?;
        }
    }
    gone.sort_by_key(|range| Reverse(range.from));
    let places = gone.iter().map(|range| {
        let from = tr.mapping.after_since(first, range.from);
        (from, tr.mapping.before_since(first, range.to).max(from))
    });
    let places: Vec<_> = places.collect();
    places.into_iter().try_for_each(|(from, to)| delete(tr, from, to))
}

/// Delete a part, and the blocks around it when nothing is left in them.
pub(crate) fn delete(tr: &mut Transform, from: usize, to: usize) -> Result<()> {
    let first = tr.mapping.len();
    tr.delete(from, to)?;
    let at = tr.mapping.before_since(first, from).min(tr.doc.content().size());
    let place = tr.doc.resolve(at)?;
    let depths = (1..=place.depth()).rev();
    let Some(empty) = depths.take_while(|depth| is_empty(place.node(*depth))).last() else {
        return Ok(());
    };
    // A cell stays where it is, empty: without it, the rest of its row would move to other columns.
    if empty > 0 && place.node(empty - 1).name() == "tableRow" {
        return Ok(());
    }
    let (from, to) = (place.before(empty), place.after(empty));
    if empty > 1 || tr.doc.children().len() > 1 {
        return tr.delete(from, to);
    }
    // The document needs one block.
    if place.node(1).name() != "paragraph" {
        tr.replace_with(from, to, Node::empty_paragraph().into())?;
    }
    Ok(())
}

/// Whether a block has no text and nothing else to see.
fn is_empty(node: &Node) -> bool {
    !node.is_leaf() && node.children().iter().all(|child| !child.is_inline() && is_empty(child))
}
