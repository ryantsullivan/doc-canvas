//! Open suggestions and comments between the live document, where they are marks, and their side files,
//! where they are anchors. Anchors are about the original text, the one without any suggestion, because
//! that is what is on disk.

use crate::Result;
use crate::anchor::{Anchor, TextIndex, find_anchor};
use crate::diff::{Hunk, Prefer, hunks, matches_from_ends, same_ends};
use crate::edits::words;
use crate::sidecar::{Author, AuthorKind, Suggestion, SuggestionFile, SuggestionPart};
use crate::suggest::{
    Kind, SuggestionRange, has_attribute, of_block, settle_all, suggest_delete,
    suggest_insert_blocks, suggest_replace, suggestion_ranges,
};
use doc_markdown::{self as json, Suggestions, parse, serialize};
use doc_model::{Fragment, Mark, Node, Transform, Visit};
use serde_json::{Map, Value};

/// The original text: every suggestion rejected.
pub fn to_original(doc: &Node) -> Result<Transform> {
    let mut tr = Transform::new(doc.clone());
    settle_all(&mut tr, false, None)?;
    Ok(tr)
}

/// Whether everything in a node is inserted by one suggestion.
fn is_inserted_by(node: &Node, id: &str) -> bool {
    fn all(node: &Node, id: &str, has_any: &mut bool) -> bool {
        let is_own = if has_attribute(node) {
            of_block(node).is_some_and(|(kind, attrs)| {
                kind == Kind::Insert && attrs.get("id").is_some_and(|other| other == id)
            })
        } else if node.is_inline() {
            let is_own = |mark: &Mark| mark.attrs().text("id") == id;
            node.marks().iter().any(|mark| mark.name() == "suggestionInsert" && is_own(mark))
        } else {
            return node.children().iter().all(|child| all(child, id, has_any));
        };
        *has_any = true;
        is_own
    }
    let mut has_any = false;
    all(node, id, &mut has_any) && has_any
}

/// A node as it is written, without its suggestions and comments.
fn plain(node: &Node) -> json::Node {
    fn strip(node: &mut json::Node) {
        let is_kept =
            |kind: &str| !matches!(kind, "suggestionInsert" | "suggestionDelete" | "comment");
        node.marks.retain(|mark| is_kept(&mark.kind));
        if let Some(suggestion) = node.attrs.as_mut().and_then(|attrs| attrs.get_mut("suggestion"))
        {
            *suggestion = Value::Null;
        }
        node.content.iter_mut().for_each(strip);
    }
    let mut node = node.to_json();
    strip(&mut node);
    node
}

fn markdown(content: Vec<json::Node>, container: Option<&str>) -> String {
    let content = match container {
        Some(kind) => vec![json::Node::new(kind).content(content)],
        None => content,
    };
    let text = serialize(&content, None, Suggestions::Accepted);
    text.trim_end_matches('\n').into()
}

/// Inline nodes as Markdown. Spaces at either end are written as references, because Markdown would
/// drop them.
fn inline_markdown(nodes: &[Node]) -> String {
    const SPACES: [(&str, char); 4] = [("&#x20;", ' '), ("&#x9;", '\t'), (" ", ' '), ("\t", '\t')];
    let texts = nodes.iter().map(|node| match node.name() {
        "text" => node.text(),
        "hardBreak" => "\n",
        _ => "\u{FFFC}",
    });
    let text: String = texts.collect();
    let is_space = |char| matches!(char, ' ' | '\t');
    let start = text.trim_start_matches(is_space);
    let encoded = |spaces: &str| -> String {
        spaces.chars().map(|char| if char == '\t' { "&#x9;" } else { "&#x20;" }).collect()
    };
    let before = encoded(&text[..text.len() - start.len()]);
    let after = encoded(&start[start.trim_end_matches(is_space).len()..]);
    let written = markdown(nodes.iter().map(plain).collect(), Some("paragraph"));
    let mut middle = &written[..];
    while let Some(rest) = SPACES.iter().find_map(|(space, _)| middle.strip_prefix(space)) {
        middle = rest;
    }
    while let Some(rest) = SPACES.iter().find_map(|(space, _)| middle.strip_suffix(space)) {
        middle = rest;
    }
    format!("{before}{middle}{after}")
}

/// The inline nodes between two positions.
fn inline_between(doc: &Node, from: usize, to: usize) -> Result<Vec<Node>> {
    fn collect(nodes: &[Node], found: &mut Vec<Node>) {
        for node in nodes {
            if node.is_inline() {
                found.push(node.clone());
            } else {
                collect(node.children(), found);
            }
        }
    }
    let mut found = Vec::new();
    collect(doc.slice(from, to)?.content.nodes(), &mut found);
    Ok(found)
}

/// The parts of each suggestion, and what its first mark says of it.
#[derive(Default)]
struct Found(Vec<(String, Map<String, Value>, Vec<SuggestionPart>)>);

impl Found {
    fn add(&mut self, range: &SuggestionRange, part: SuggestionPart) {
        match self.0.iter_mut().find(|(id, ..)| *id == range.id) {
            Some((_, _, parts)) => parts.push(part),
            None => self.0.push((range.id.clone(), range.attrs.clone(), vec![part])),
        }
    }
}

/// The side files of every open suggestion. `about` gives who made one and why, from its id and what
/// its marks say.
pub fn extract_suggestions(
    doc: &Node,
    about: impl Fn(&str, &Map<String, Value>) -> Suggestion,
) -> Result<Vec<SuggestionFile>> {
    let ranges = suggestion_ranges(doc);
    if ranges.is_empty() {
        return Ok(Vec::new());
    }
    let original = to_original(doc)?;
    let map = &original.mapping;
    let index = TextIndex::new(&original.doc);
    let mut found = Found::default();
    // Whole blocks first, as few as possible: an inserted list, not each of its items.
    let mut covered: Vec<(usize, usize)> = Vec::new();
    doc.visit(|visit| {
        let Visit { node, at, parent, index: number } = visit;
        let is_covered = |at: usize| covered.iter().any(|(from, to)| at >= *from && at < *to);
        if node.is_inline() || is_covered(at) {
            return false;
        }
        let in_node = |range: &&SuggestionRange| {
            range.kind == Kind::Insert && range.from >= at && range.to <= visit.end()
        };
        let Some(range) =
            ranges.iter().find(in_node).filter(|range| is_inserted_by(node, &range.id))
        else {
            return true;
        };
        let siblings = parent.children()[number..].iter();
        let group: Vec<_> = siblings.take_while(|node| is_inserted_by(node, &range.id)).collect();
        let end = at + group.iter().map(|node| node.size()).sum::<usize>();
        covered.push((at, end));
        let container = Some(parent.name()).filter(|name| *name != "doc");
        // The first items of a list have no item before them, so they go before what is after them.
        let before = container.is_some() && number == 0;
        let anchor = if before {
            let after = map.after(end);
            index.anchor(after, after)
        } else {
            index.block_point(map.before(at))
        };
        let part = SuggestionPart {
            anchor,
            insert: markdown(group.into_iter().map(plain).collect(), container),
            blocks: true,
            container: container.map(Into::into),
            before,
        };
        found.add(range, part);
        false
    });

    // Then text: something deleted, often with what is inserted for it right after.
    let is_left = |range: &&SuggestionRange| {
        !covered.iter().any(|(from, to)| range.from >= *from && range.to <= *to)
    };
    let mut rest = ranges.iter().filter(is_left).peekable();
    while let Some(range) = rest.next() {
        let mut part = SuggestionPart::default();
        if range.kind == Kind::Delete {
            part.anchor = index.anchor(map.after(range.from), map.before(range.to));
            let is_pair = |next: &&SuggestionRange| {
                next.id == range.id && next.kind == Kind::Insert && next.from == range.to
            };
            if let Some(next) = rest.next_if(is_pair)
                && !next.is_block
            {
                part.insert = inline_markdown(&inline_between(doc, next.from, next.to)?);
            }
        } else {
            let at = map.before(range.from);
            if range.is_block {
                part.anchor = index.block_point(at);
                part.insert =
                    markdown(doc.node_at(range.from).map(plain).into_iter().collect(), None);
                part.blocks = true;
            } else {
                part.anchor = index.anchor(at, at);
                part.insert = inline_markdown(&inline_between(doc, range.from, range.to)?);
            }
        }
        found.add(range, part);
    }
    let files = found.0.into_iter().map(|(id, attrs, parts)| SuggestionFile {
        suggestion: Suggestion { id: id.clone(), ..about(&id, &attrs) },
        parts,
    });
    Ok(files.collect())
}

/// Where each comment thread is, from its marks.
pub fn comment_anchors(doc: &Node) -> Result<Vec<(String, Anchor)>> {
    struct Span<'a> {
        id: &'a str,
        from: usize,
        to: usize,
        is_new: bool,
    }
    let mut spans: Vec<Span> = Vec::new();
    doc.visit(|visit| {
        let marks = visit.node.marks();
        let is_new = marks.iter().any(|mark| mark.name() == "suggestionInsert");
        for mark in marks.iter().filter(|mark| mark.name() == "comment") {
            let id = mark.attrs().text("id");
            let (from, to) = (visit.at, visit.end());
            match spans.iter_mut().find(|span| span.id == id) {
                // Words that are only proposed are not in the original text. A block that someone
                // proposes to move has its comment twice, and it stays where the block still is.
                Some(span) if is_new && !span.is_new => {}
                Some(span) if is_new == span.is_new => span.to = to,
                Some(span) => *span = Span { id, from, to, is_new },
                None => spans.push(Span { id, from, to, is_new }),
            }
        }
        !visit.node.is_inline()
    });
    if spans.is_empty() {
        return Ok(Vec::new());
    }
    let original = to_original(doc)?;
    let map = &original.mapping;
    let index = TextIndex::new(&original.doc);
    let anchors = spans
        .iter()
        .map(|span| (span.id.into(), index.anchor(map.after(span.from), map.before(span.to))));
    Ok(anchors.collect())
}

#[derive(Clone, Debug)]
pub struct Restored {
    pub doc: Node,
    /// The ids of those whose text is not in the document.
    pub lost_suggestions: Vec<String>,
    pub lost_threads: Vec<String>,
}

/// Put the suggestions and comments of side files back in the original text.
pub fn restore<'a>(
    original: &Node,
    suggestions: &[SuggestionFile],
    threads: impl IntoIterator<Item = (&'a str, &'a Anchor)>,
) -> Result<Restored> {
    let index = TextIndex::new(original);
    put_back(original, suggestions, threads, |anchor| index.locate(anchor))
}

/// Lay the open suggestions and comments of some blocks over `next`, the blocks that take their place:
/// they stay on their words, wherever those are now. `None` when words that someone proposed would be
/// lost.
pub fn carry_over(before: &Node, next: &Node) -> Result<Option<Node>> {
    let files = extract_suggestions(before, |id, attrs| suggestion_of(id, attrs, ""))?;
    let threads = comment_anchors(before)?;
    if files.is_empty() && threads.is_empty() {
        return Ok(Some(next.clone()));
    }
    let old = TextIndex::new(&to_original(before)?.doc);
    let index = TextIndex::new(next);
    let moved = SpanMap::new(&old.text, &index.text);
    let find = |anchor: &Anchor| match &moved {
        None => index.locate(anchor),
        Some(moved) => {
            let (from, to) = moved.span(find_anchor(&old.text, anchor)?);
            Some(index.range(from, to))
        }
    };
    let threads = threads.iter().map(|(id, anchor)| (id.as_str(), anchor));
    let restored = put_back(next, &files, threads, find)?;
    // What only takes words out has nothing to lose.
    let is_lost = files.iter().any(|file| {
        restored.lost_suggestions.contains(&file.suggestion.id)
            && file.parts.iter().any(|part| !part.insert.is_empty())
    });
    Ok((!is_lost).then_some(restored.doc))
}

/// Where a stretch of one text is in another, by the words they share.
struct SpanMap(Vec<Hunk>);

impl SpanMap {
    /// More words than this, old times new, are not compared one by one.
    const MOST: usize = 4_000_000;

    /// `None` when the texts are too long.
    fn new(before: &[u16], after: &[u16]) -> Option<Self> {
        let texts = [before, after].map(String::from_utf16_lossy);
        let [a, b] = [&texts[0], &texts[1]].map(|text| words(text).collect::<Vec<_>>());
        let (start, end) = same_ends(&a, &b);
        if (a.len() - start - end) * (b.len() - start - end) > Self::MOST {
            return None;
        }
        let offsets = |words: &[&str]| -> Vec<usize> {
            let sizes = words.iter().scan(0, |at, word| {
                *at += doc_model::text::units(word);
                Some(*at)
            });
            std::iter::once(0).chain(sizes).collect()
        };
        let (old, new) = (offsets(&a), offsets(&b));
        let pairs = matches_from_ends(&a, &b, Prefer::Old);
        let hunks = hunks(&pairs, a.len(), b.len()).into_iter().map(|hunk| Hunk {
            old: old[hunk.old.start]..old[hunk.old.end],
            new: new[hunk.new.start]..new[hunk.new.end],
        });
        Some(Self(hunks.collect()))
    }

    /// `is_after`: whether what changed right at `at` is before it, and so not part of the stretch.
    fn offset(&self, at: usize, is_after: bool) -> usize {
        let (mut old, mut new) = (0, 0);
        for hunk in &self.0 {
            let is_past = is_after && hunk.old.is_empty();
            if at < hunk.old.start || (at == hunk.old.start && !is_past) {
                break;
            }
            if at < hunk.old.end {
                return if is_after { hunk.new.start } else { hunk.new.end };
            }
            (old, new) = (hunk.old.end, hunk.new.end);
        }
        new + at - old
    }

    fn span(&self, (from, to): (usize, usize)) -> (usize, usize) {
        let start = self.offset(from, from < to);
        (start, start.max(self.offset(to, false)))
    }
}

/// Who made a suggestion that only its marks tell of.
pub(crate) fn suggestion_of(id: &str, attrs: &Map<String, Value>, now: &str) -> Suggestion {
    let text = |name: &str| attrs.get(name).and_then(Value::as_str);
    let author = match text("author") {
        Some("claude") => Author::claude(),
        name => Author { kind: AuthorKind::Person, name: name.unwrap_or_default().into() },
    };
    Suggestion {
        id: id.into(),
        author,
        reason: text("reason").unwrap_or_default().into(),
        created_at: text("createdAt").unwrap_or(now).into(),
    }
}

/// `find` gives the positions in the original text that an anchor stands for.
fn put_back<'a>(
    original: &Node,
    suggestions: &[SuggestionFile],
    threads: impl IntoIterator<Item = (&'a str, &'a Anchor)>,
    find: impl Fn(&Anchor) -> Option<(usize, usize)>,
) -> Result<Restored> {
    let mut tr = Transform::new(original.clone());
    let (mut lost_suggestions, mut lost_threads) = (Vec::new(), Vec::new());
    for (id, anchor) in threads {
        match find(anchor).filter(|(from, to)| to > from) {
            Some((from, to)) => {
                let attrs = Map::from_iter([("id".to_owned(), id.into())]);
                tr.add_mark(from, to, &Mark::new("comment", Some(&attrs))?)?;
            }
            None => lost_threads.push(id.into()),
        }
    }
    for SuggestionFile { suggestion, parts } in suggestions {
        let mut is_found = false;
        for part in parts {
            let Some((from, to)) = find(&part.anchor) else { continue };
            let (from, to) = (tr.mapping.after(from), tr.mapping.before(to));
            if part.blocks {
                let blocks = parse_blocks(&part.insert, part.container.as_deref())?;
                let (at, place) = if part.before {
                    (from, Where::Before)
                } else if part.anchor.prefix.is_empty() {
                    (to, Where::Start)
                } else {
                    (to, Where::After)
                };
                is_found |= insert_blocks_at(&mut tr, at, &blocks, Some(suggestion), place)?;
            } else if !part.insert.is_empty() {
                // Code, which the text here can be by now, takes no proposed words.
                if !tr.doc.resolve(from)?.parent().kind().allows_marks {
                    continue;
                }
                let content = parse(&part.insert)?.doc.content.into_iter().next();
                let content = content.map_or_else(Vec::new, |first| first.content);
                suggest_replace(&mut tr, from, to, &nodes(&content)?, suggestion)?;
                is_found = true;
            } else if to > from {
                suggest_delete(&mut tr, from, to, suggestion)?;
                is_found = true;
            }
        }
        if !is_found {
            lost_suggestions.push(suggestion.id.clone());
        }
    }
    Ok(Restored { doc: tr.doc, lost_suggestions, lost_threads })
}

pub(crate) fn nodes(nodes: &[json::Node]) -> Result<Fragment> {
    let nodes = nodes.iter().map(Node::from_json).collect::<doc_model::Result<_>>()?;
    Ok(Fragment::from_nodes(nodes))
}

/// The blocks of some Markdown. Those in a `container` that it starts with, when one is given.
pub fn parse_blocks(markdown: &str, container: Option<&str>) -> Result<Fragment> {
    let doc = parse(markdown)?.doc;
    match doc.content.first() {
        Some(first) if Some(first.kind.as_str()) == container => nodes(&first.content),
        _ => nodes(&doc.content),
    }
}

/// Where blocks go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Where {
    After,
    Before,
    /// At the start of the document.
    Start,
}

/// Insert blocks next to the innermost block around a position whose parent can have them. They are a
/// suggestion when `by` is given. Gives whether there was such a place.
pub fn insert_blocks_at(
    tr: &mut Transform,
    at: usize,
    blocks: &Fragment,
    by: Option<&Suggestion>,
    place: Where,
) -> Result<bool> {
    if blocks.is_empty() {
        return Ok(true);
    }
    let can_go = |parent: &Node, index: usize| parent.can_replace(index, index, blocks.nodes());
    let at = tr.doc.resolve(at.min(tr.doc.content().size()))?;
    let found = if place == Where::Start {
        can_go(&tr.doc, 0).then_some(0)
    } else if at.depth() == 0 {
        can_go(&tr.doc, at.index(0)).then_some(at.at)
    } else {
        let is_after = place == Where::After;
        let depth = (1..=at.depth())
            .rev()
            .find(|depth| can_go(at.node(depth - 1), at.index(depth - 1) + usize::from(is_after)));
        depth.map(|depth| if is_after { at.after(depth) } else { at.before(depth) })
    };
    let Some(at) = found else { return Ok(false) };
    match by {
        Some(by) => suggest_insert_blocks(tr, at, blocks, by)?,
        None => tr.insert(at, blocks.clone())?,
    }
    Ok(true)
}
