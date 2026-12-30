//! The edits behind Claude's tools: finding a passage as Claude quotes it, and changing as little as
//! possible to turn one text into another, as a suggestion or not.

use crate::anchor::{Anchor, OBJECT, TextIndex, find, find_all, units};
use crate::block_ids::find_block;
use crate::diff::{Hunk, Prefer, hunks, matches, matches_from_ends, same_ends};
use crate::sidecar::Suggestion;
use crate::suggest::{
    Kind, SuggestionRange, accept_suggestion, delete, has_attribute, list_suggestions, of_block,
    reject_part, reject_suggestion, suggest_delete, suggest_insert_blocks, suggest_replace,
    suggestion_ranges,
};
use crate::tracking::{nodes, parse_blocks, to_original};
use crate::{Error, Result};
use doc_markdown::{is_space, parse, trim};
use doc_model::{Fragment, Mark, Node, Transform, Visit};
use serde_json::Value;
use std::cell::RefCell;
use unicode_normalization::char::is_combining_mark;

/// A part of the live document.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Range {
    pub from: usize,
    pub to: usize,
}

/* ---- finding ---- */

/// The one place where the original text has a quote. When it is not there as it is, the quote is read
/// as Markdown, and after that, spaces and kinds of quotation marks do not matter.
pub fn find_quote(doc: &Node, quote: &str) -> Result<Range> {
    if trim(quote).is_empty() {
        return Error::call("`find` is empty. Quote the exact text to change.");
    }
    let original = to_original(doc)?;
    let (from, to) = match &quoted(&original.doc, quote)[..] {
        [] => {
            let words = trim(quote);
            let open = list_suggestions(doc).into_iter().find(|open| open.inserted.contains(words));
            if let Some(open) = open {
                return Error::call(format!(
                    "\"{}\" is only in an open suggestion ({}).",
                    clip(quote),
                    open.id
                ));
            }
            return Error::call(format!(
                "\"{}\" is not in the doc. Read the doc again and quote its text exactly.",
                clip(quote)
            ));
        }
        [place] => *place,
        places => {
            return Error::call(format!(
                "\"{}\" appears {} times. Quote a few more words so it is unique, or use blockId.",
                clip(quote),
                places.len()
            ));
        }
    };
    let back = original.mapping.inverted();
    Ok(Range { from: back.after(from), to: back.before(to) })
}

/// Where a document has a quote, as positions.
fn quoted(doc: &Node, quote: &str) -> Vec<(usize, usize)> {
    let index = TextIndex::new(doc);
    let places = |quote: &str| -> Vec<_> {
        let quote = units(quote);
        find_all(&index.text, &quote).map(|at| (at, at + quote.len())).collect()
    };
    let mut found = places(quote);
    if found.is_empty() {
        let plain = without_syntax(quote);
        if !plain.is_empty() {
            found = places(&plain);
        }
        if found.is_empty() {
            found.extend(find_loosely(&index.text, &plain));
        }
    }
    let mut found: Vec<_> = found.into_iter().map(|(from, to)| index.range(from, to)).collect();
    let (quote, atoms) = with_atoms(quote);
    if found.is_empty() && !atoms.is_empty() {
        let places = places(&without_syntax(&quote));
        found.extend(places.into_iter().map(|(from, to)| index.range(from, to)));
        found.retain(|(from, to)| atoms_in(doc, *from, *to) == atoms);
    }
    found
}

/// A quote with one character for each formula, picture and footnote marker in it, as they count in the
/// text of a document, and what those are.
fn with_atoms(quote: &str) -> (String, Vec<String>) {
    let atoms = RefCell::new(Vec::new());
    let text = replace_all(quote, |before, text| {
        let size = match text.chars().next()? {
            _ if before.ends_with('\\') => return None,
            '!' => link(text)?.0,
            '[' => text.strip_prefix("[^")?.find(']').filter(|size| *size > 0)? + 3,
            '$' => {
                let latex = text[1..].split(['$', '\n']).next().filter(|latex| {
                    !latex.is_empty()
                        && trim(latex) == *latex
                        && text[1 + latex.len()..].starts_with('$')
                })?;
                latex.len() + 2
            }
            _ => return None,
        };
        atoms.borrow_mut().push(text[..size].to_owned());
        Some((size, OBJECT.into()))
    });
    (text, atoms.into_inner())
}

/// The formulas and other parts of a text that are not text, as Markdown.
fn atoms_in(doc: &Node, from: usize, to: usize) -> Vec<String> {
    let mut atoms = Vec::new();
    doc.visit_between(from, to, |Visit { node, .. }| {
        let text = |name| node.attrs().text(name);
        match node.name() {
            "inlineMath" => atoms.push(format!("${}$", text("latex"))),
            "footnoteRef" => atoms.push(format!("[^{}]", text("label"))),
            "rawInline" => atoms.push(text("source").to_owned()),
            _ if node.is_leaf() && !node.is_text() => atoms.push(String::new()),
            _ => {}
        }
        true
    });
    atoms
}

fn is_word(char: char) -> bool {
    char.is_ascii_alphanumeric() || char == '_'
}

fn is_line_end(char: char) -> bool {
    matches!(char, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// Replace what `take` finds: it gets the text before a place and from there on, and gives the size of
/// what goes and what comes for it.
fn replace_all(text: &str, take: impl Fn(&str, &str) -> Option<(usize, String)>) -> String {
    let mut result = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(next) = text[at..].chars().next() {
        match take(&text[..at], &text[at..]) {
            Some((size, new)) => {
                result.push_str(&new);
                at += size;
            }
            None => {
                result.push(next);
                at += next.len_utf8();
            }
        }
    }
    result
}

/// `[label](address)`, also with `!` before it: its size, and the label.
fn link(text: &str) -> Option<(usize, String)> {
    let label = text.strip_prefix('!').unwrap_or(text).strip_prefix('[')?;
    let (label, rest) = label.split_once(']')?;
    let (_, rest) = rest.strip_prefix('(')?.split_once(')')?;
    Some((text.len() - rest.len(), label.into()))
}

/// A tag that Markdown files have for want of a syntax.
fn tag(text: &str) -> Option<(usize, String)> {
    let rest = text.strip_prefix('<')?;
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    let size = rest.find(|char: char| !char.is_ascii_alphabetic())?;
    let (name, rest) = rest.split_at(size);
    let is_known =
        ["mark", "sup", "sub", "kbd", "br"].iter().any(|tag| name.eq_ignore_ascii_case(tag));
    let rest = rest.trim_start_matches(is_space);
    let rest = rest.strip_prefix('/').unwrap_or(rest).strip_prefix('>').filter(|_| is_known)?;
    Some((text.len() - rest.len(), String::new()))
}

/// Text between two of the same marker of two characters, on one line.
fn double(text: &str) -> Option<(usize, String)> {
    let marker = ["**", "__", "~~", "=="].into_iter().find(|marker| text.starts_with(marker))?;
    let inner = &text[marker.len()..];
    let first = inner.chars().next()?;
    let end = first.len_utf8() + inner[first.len_utf8()..].find(marker)?;
    let inner = &inner[..end];
    (!inner.contains(is_line_end)).then(|| (end + 2 * marker.len(), inner.into()))
}

/// Text between two `*` or `_`, on one line, with no word right outside of them: the shortest, but a
/// single character only when nothing longer is there.
fn single(text: &str) -> Option<(usize, String)> {
    let is_marker = |char| matches!(char, '*' | '_');
    let inner = text.strip_prefix(is_marker)?;
    let mut last = None;
    let mut shortest = None;
    for (at, char) in inner.char_indices() {
        let is_closed = last.is_some_and(|last| !is_space(last)) && is_marker(char);
        if is_closed && !inner[at + 1..].starts_with(|next| is_word(next) || next == '*') {
            let found = Some((at + 2, inner[..at].into()));
            if inner[..at].chars().nth(1).is_some() {
                return found;
            }
            shortest = found;
        }
        if is_line_end(char) || (at == 0 && is_space(char)) {
            break;
        }
        last = Some(char);
    }
    shortest
}

fn code(text: &str) -> Option<(usize, String)> {
    let (code, _) = text.strip_prefix('`')?.split_once('`')?;
    (!code.is_empty()).then(|| (code.len() + 2, code.into()))
}

fn escaped(text: &str) -> Option<(usize, String)> {
    let char = text.strip_prefix('\\')?.chars().next()?;
    "\\`*_{}[]()#+-.!|~<>$".contains(char).then(|| (2, char.into()))
}

/// What a line starts with that makes it a heading, an item or a quote. Its spaces can go over more
/// lines.
fn line_start(text: &str) -> Option<usize> {
    let spaces = |text: &str| {
        let rest = text.trim_start_matches(is_space);
        (rest.len() < text.len()).then_some(rest.len())
    };
    // Up to three spaces, but as many as there are.
    let mut line = text;
    for _ in 0..3 {
        line = line.strip_prefix(is_space).unwrap_or(line);
    }
    let rest = match line.chars().next()? {
        '#' => {
            let rest = line.trim_start_matches('#');
            spaces(rest).filter(|_| line.len() - rest.len() <= 6)?
        }
        '-' | '*' | '+' => {
            let rest = spaces(&line[1..])?;
            let item = &line[line.len() - rest..];
            let check = ["[ ]", "[x]", "[X]"].iter().find_map(|check| item.strip_prefix(check));
            check.and_then(spaces).unwrap_or(rest)
        }
        '0'..='9' => {
            let rest = line.trim_start_matches(|char: char| char.is_ascii_digit());
            spaces(rest.strip_prefix(['.', ')'])?)?
        }
        '>' => line[1..].strip_prefix(is_space).unwrap_or(&line[1..]).len(),
        _ => return None,
    };
    Some(text.len() - rest)
}

/// A quote without its Markdown: what the page shows.
fn without_syntax(quote: &str) -> String {
    let text = replace_all(quote, |_, text| link(text));
    let text = replace_all(&text, |_, text| tag(text));
    let text = replace_all(&text, |_, text| double(text));
    let text = replace_all(&text, |before, text| {
        let is_free = !before.ends_with(|char| is_word(char) || char == '*');
        single(text).filter(|_| is_free)
    });
    let text = replace_all(&text, |_, text| code(text));
    let text = replace_all(&text, |_, text| escaped(text));
    replace_all(&text, |before, text| {
        let is_start = before.is_empty() || before.ends_with(is_line_end);
        line_start(text).filter(|_| is_start).map(|size| (size, String::new()))
    })
}

/// The one place with the same text when spaces and kinds of quotation marks and dashes do not matter.
fn find_loosely(text: &[u16], quote: &str) -> Option<(usize, usize)> {
    fn fold(char: char) -> char {
        match char {
            '‘' | '’' => '\'',
            '“' | '”' => '"',
            '–' | '—' => '-',
            _ if is_space(char) => ' ',
            _ => char,
        }
    }
    /// With one space for many, and where each unit was.
    fn folded(text: &[u16]) -> (Vec<u16>, Vec<usize>) {
        const SPACE: u16 = b' ' as u16;
        let mut result: (Vec<u16>, Vec<usize>) = Default::default();
        for (at, unit) in text.iter().enumerate() {
            let unit = char::from_u32((*unit).into()).map_or(*unit, |char| fold(char) as u16);
            if unit != SPACE || result.0.last() != Some(&SPACE) {
                result.0.push(unit);
                result.1.push(at);
            }
        }
        result
    }
    let (quote, _) = folded(&units(trim(quote)));
    let (text, places) = folded(text);
    let from = find(&text, &quote, 0).filter(|_| !quote.is_empty())?;
    let is_only = find(&text, &quote, from + 1).is_none();
    is_only.then(|| (places[from], places[from + quote.len() - 1] + 1))
}

/// The start of a text, on one line.
fn clip(text: &str) -> String {
    const MOST: usize = 60;
    let words: Vec<_> = text.split(is_space).filter(|word| !word.is_empty()).collect();
    let line = words.join(" ");
    if doc_model::text::units(&line) <= MOST {
        return line;
    }
    format!("{}…", &line[..doc_model::text::byte(&line, MOST - 1)])
}

/// Blocks next to each other, by their ids, and where they are.
pub fn find_blocks<'a>(doc: &'a Node, ids: &[impl AsRef<str>]) -> Result<(Range, Vec<&'a Node>)> {
    let mut found = Vec::new();
    for id in ids.iter().map(AsRef::as_ref) {
        found.push(find_block(doc, id).ok_or_else(|| {
            Error::Call(format!("No block with id {id}. Read the outline again for current ids."))
        })?);
    }
    found.sort_by_key(|(at, _)| *at);
    let (Some((from, _)), Some((last, node))) = (found.first(), found.last()) else {
        return Error::call("Give at least one block id.");
    };
    // Two that are next to each other are in the same block, or one of them would hold the other.
    if found.windows(2).any(|pair| pair[0].0 + pair[0].1.size() != pair[1].0) {
        return Error::call(
            "Block ids must be next to each other, with no other block between them.",
        );
    }
    let range = Range { from: *from, to: last + node.size() };
    Ok((range, found.into_iter().map(|(_, node)| node).collect()))
}

/// Claude's own open suggestions that a change of a passage takes the place of.
#[derive(Clone, Debug, PartialEq)]
pub struct Revised {
    /// At least one. The new suggestion takes the first.
    ids: Vec<String>,
    /// The passage, with the parts of the suggestions that belong to it.
    range: Range,
    /// Those on the words that the suggestions add, and where each starts.
    comments: Vec<(usize, Mark)>,
    /// They change more than the passage, and that stays open.
    is_part: bool,
}

impl Revised {
    pub fn id(&self) -> &str {
        &self.ids[0]
    }

    pub fn ids(&self) -> &[String] {
        &self.ids
    }

    /// Whether the suggestions change more than the passage. Then the new text belongs to the first of them.
    pub fn is_part(&self) -> bool {
        self.is_part
    }

    /// Take the suggestions back, and make another `change` where the passage is then. A comment on
    /// words that go with them moves to those that come. Gives how many changes that took.
    pub fn replace(
        &self,
        tr: &mut Transform,
        change: impl FnOnce(&mut Transform, Range) -> Result<usize>,
    ) -> Result<usize> {
        let first = tr.mapping.len();
        for id in &self.ids {
            if self.is_part {
                let from = tr.mapping.before_since(first, self.range.from);
                let to = tr.mapping.after_since(first, self.range.to);
                reject_part(tr, id, from, to)?;
            } else {
                reject_suggestion(tr, id)?;
            }
        }
        let range = Range {
            from: tr.mapping.before_since(first, self.range.from),
            to: tr.mapping.after_since(first, self.range.to),
        };
        let changes = change(tr, range)?;
        let is_new = |open: &SuggestionRange| open.id == self.ids[0] && open.kind == Kind::Insert;
        let mut new = suggestion_ranges(&tr.doc);
        new.retain(|open| is_new(open) && !open.is_block);
        for (at, comment) in &self.comments {
            let at = tr.mapping.before_since(first, *at);
            let away =
                |new: &&SuggestionRange| new.from.saturating_sub(at).max(at.saturating_sub(new.to));
            if let Some(nearest) = new.iter().min_by_key(away)
                && !has_mark(&tr.doc, comment)
            {
                tr.add_mark(nearest.from, nearest.to, comment)?;
            }
        }
        Ok(changes)
    }
}

fn has_mark(doc: &Node, mark: &Mark) -> bool {
    let mut found = false;
    doc.visit(|Visit { node, .. }| {
        found |= node.marks().contains(mark);
        !found
    });
    found
}

/// Whether a passage can be changed: not when it has a part of someone's open suggestion. Those of
/// Claude can be revised, and what they change outside of the passage stays. Only a passage that they take
/// away cannot be changed alone: what comes for it can be elsewhere, and would then be there twice.
pub fn revisable(doc: &Node, range: Range) -> Result<Option<Revised>> {
    let mut open = suggestion_ranges(doc);
    let mut ids: Vec<String> = Vec::new();
    for part in open.iter().filter(|open| open.from < range.to && open.to > range.from) {
        if part.text("author") != "claude" {
            return Error::call(format!(
                "That passage already has an open suggestion (one from {}, {}). Wait for the person to accept or reject it, or reply in its thread.",
                part.text("author"),
                part.id
            ));
        }
        if !ids.contains(&part.id) {
            ids.push(part.id.clone());
        }
    }
    if ids.is_empty() {
        return Ok(None);
    }
    open.retain(|open| ids.contains(&open.id));
    let wide = with_other_halves(&open, range);
    let is_inside = |open: &&SuggestionRange| open.from >= wide.from && open.to <= wide.to;
    let is_apart = |open: &&SuggestionRange| open.to <= wide.from || open.from >= wide.to;
    let is_part = !open.iter().all(|open| is_inside(&open));
    if is_part && (!open.iter().all(|open| is_inside(&open) || is_apart(&open)) || goes(doc, wide)?)
    {
        // Also those between them: blocks are only rewritten together with no other one between.
        let index = |at: usize| doc.resolve(at).map(|place| place.index(0));
        let (first, last) = (
            index(open.iter().map(|open| open.from).min().unwrap_or_default())?,
            index(open.iter().map(|open| open.to).max().unwrap_or(1) - 1)?,
        );
        let blocks = doc.children().iter().take(last + 1).skip(first);
        let blocks: Vec<_> = blocks.map(|block| block.attrs().text("bid")).collect();
        return Error::call(format!(
            "That passage goes with an open suggestion of your own ({}), which changes more than it. Give blockId as [{}], with all of the text of these blocks as it should read, or wait for the person to decide.",
            ids.join(", "),
            blocks.join(", ")
        ));
    }
    open.retain(|open| is_inside(&open));
    let mut comments: Vec<(usize, Mark)> = Vec::new();
    for part in open.iter().filter(|open| open.kind == Kind::Insert) {
        doc.visit_between(part.from, part.to, |Visit { node, at, .. }| {
            for mark in node.marks().iter().filter(|mark| mark.name() == "comment") {
                if !comments.iter().any(|(_, known)| known == mark) {
                    comments.push((at, mark.clone()));
                }
            }
            true
        });
    }
    Ok(Some(Revised { ids, range: wide, comments, is_part }))
}

/// Whether a suggestion takes away the passage, or a whole block in it, with nothing in its place there.
fn goes(doc: &Node, range: Range) -> Result<bool> {
    let is_deleted =
        |node: &Node| node.marks().iter().any(|mark| mark.name() == "suggestionDelete");
    let from = doc.resolve(range.from)?;
    if from.parent().is_textblock() {
        let mut is_gone = true;
        doc.visit_between(range.from, range.to, |Visit { node, .. }| {
            is_gone &= is_deleted(node);
            true
        });
        return Ok(is_gone);
    }
    let mut is_gone = false;
    let mut after_deleted = false;
    doc.visit_between(range.from, range.to, |Visit { node, .. }| {
        let kind = of_block(node).map(|(kind, _)| kind);
        // One that cannot have marks has the new one right after it.
        is_gone |= after_deleted && kind != Some(Kind::Insert);
        after_deleted = kind == Some(Kind::Delete);
        is_gone |= node.is_textblock()
            && !node.children().is_empty()
            && node.children().iter().all(is_deleted);
        !has_attribute(node) && !node.is_textblock()
    });
    Ok(is_gone || after_deleted)
}

/// Words of an open suggestion of Claude's own, and what is to come for them.
pub struct Reworded {
    id: String,
    range: Range,
    how: How,
}

enum How {
    /// They are all proposed, so they just change.
    Words(Fragment),
    /// Some are from the text as it was: the paragraph as it is to read, and what it takes the place of.
    Paragraph(Fragment, Revised),
}

/// Find a quote that only a suggestion of Claude's own makes true, and read what comes for it.
pub fn reword(doc: &Node, quote: &str, markdown: &str) -> Result<Option<Reworded>> {
    if trim(quote).is_empty() {
        return Ok(None);
    }
    let mut view = Transform::new(doc.clone());
    for open in list_suggestions(doc) {
        if open.author == "claude" {
            accept_suggestion(&mut view, &open.id)?;
        } else {
            reject_suggestion(&mut view, &open.id)?;
        }
    }
    let [(from, to)] = quoted(&view.doc, quote)[..] else { return Ok(None) };
    let back = view.mapping.inverted();
    let range = Range { from: back.after(from), to: back.before(to) };
    let (start, end) = (doc.resolve(range.from)?, doc.resolve(range.to)?);
    if !start.parent().is_textblock() || !start.has_same_parent(&end) {
        return Ok(None);
    }
    let content = inline_for(doc, range, markdown)?;
    let content = with_formats_of(&view.doc, Range { from, to }, quote, content)?;
    let open = suggestion_ranges(doc);
    let is_around = |open: &&SuggestionRange| {
        open.kind == Kind::Insert && open.from <= range.from && open.to >= range.to
    };
    if let Some(open) = open.iter().find(is_around) {
        let content = if open.is_block {
            content
        } else {
            let mark = Mark::new("suggestionInsert", Some(&open.attrs))?;
            let nodes =
                content.nodes().iter().map(|node| node.with_marks(mark.add_to(node.marks())));
            Fragment::from_nodes(nodes.collect())
        };
        return Ok(Some(Reworded { id: open.id.clone(), range, how: How::Words(content) }));
    }
    let depth = start.depth();
    let paragraph = Range { from: start.start(depth), to: start.end(depth) };
    let Some(revised) = revisable(doc, paragraph)? else { return Ok(None) };
    let place = view.doc.resolve(from)?;
    let old = place.parent().content();
    let at = place.parent_offset();
    let (before, after) = (old.cut(0, at), old.cut(at + to - from, old.size()));
    let nodes = [&before, &content, &after].into_iter().flat_map(Fragment::nodes).cloned();
    let new = Fragment::from_nodes(nodes.collect());
    let id = revised.id().into();
    Ok(Some(Reworded { id, range, how: How::Paragraph(new, revised) }))
}

impl Reworded {
    /// The suggestion that has the words, and keeps the new ones.
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn range(&self) -> Range {
        self.range
    }

    /// Gives how many changes it took. `by` is the suggestion as it is.
    pub fn apply(&self, tr: &mut Transform, by: &Suggestion) -> Result<usize> {
        match &self.how {
            How::Words(new) if new.is_empty() => {
                delete(tr, self.range.from, self.range.to)?;
                Ok(1)
            }
            How::Words(new) => replace_inline(tr, self.range, new, None),
            How::Paragraph(new, revised) => {
                revised.replace(tr, |tr, range| replace_inline(tr, range, new, Some(by)))
            }
        }
    }
}

/// Blocks that come for others that were only proposed too, with the ids of those, so that Claude can go
/// on with the ids that it has.
pub fn with_ids_of(doc: &Node, range: Range, blocks: Fragment) -> Fragment {
    let mut ids = Vec::new();
    let mut are_proposed = true;
    doc.visit_between(range.from, range.to, |visit| {
        let Visit { node, at, .. } = visit;
        if at < range.from {
            return true;
        }
        ids.push(node.attrs().get("bid").cloned().unwrap_or_default());
        are_proposed &= is_proposed(node);
        false
    });
    if !are_proposed || ids.len() != blocks.nodes().len() {
        return blocks;
    }
    let blocks = blocks.nodes().iter().zip(ids);
    Fragment::from_nodes(
        blocks.map(|(block, id)| block.with_attrs(block.attrs().with("bid", id))).collect(),
    )
}

/// Whether a block is all new, by a suggestion.
fn is_proposed(node: &Node) -> bool {
    if has_attribute(node) {
        return of_block(node).is_some_and(|(kind, _)| kind == Kind::Insert);
    }
    if node.is_inline() {
        return node.marks().iter().any(|mark| mark.name() == "suggestionInsert");
    }
    !node.children().is_empty() && node.children().iter().all(is_proposed)
}

/// A passage together with what comes in place of its last words, and with the words that its first ones
/// come in place of: a deletion and the insertion right after it are two halves of one change.
fn with_other_halves(open: &[SuggestionRange], range: Range) -> Range {
    let is = |open: &SuggestionRange, kind: Kind| open.kind == kind;
    let Range { mut from, mut to } = range;
    if open.iter().any(|open| is(open, Kind::Delete) && open.to == to) {
        while let Some(next) = open.iter().find(|open| is(open, Kind::Insert) && open.from == to) {
            to = next.to;
        }
    }
    if open.iter().any(|open| is(open, Kind::Insert) && open.from == from) {
        while let Some(last) = open.iter().find(|open| is(open, Kind::Delete) && open.to == from) {
            from = last.from;
        }
    }
    Range { from, to }
}

/// The anchor of a range, for the side file of a comment.
pub fn anchor_of(doc: &Node, range: Range) -> Result<Anchor> {
    let original = to_original(doc)?;
    let map = &original.mapping;
    Ok(TextIndex::new(&original.doc).anchor(map.after(range.from), map.before(range.to)))
}

/* ---- reading what Claude writes ---- */

/// Markdown as inline content, with the spaces at its ends. What is not one paragraph, such as
/// `1. Step`, is taken as it is.
pub fn inline_from_markdown(markdown: &str) -> Result<Fragment> {
    let body = markdown.trim_start_matches(is_space);
    let before = &markdown[..markdown.len() - body.len()];
    let after = &body[body.trim_end_matches(is_space).len()..];
    let body = &body[..body.len() - after.len()];
    let text = |text: &str| {
        let text = text.replace('\n', " ");
        (!text.is_empty()).then(|| Node::from_text(&text, Vec::new()))
    };
    let blocks = parse(body)?.doc.content;
    let inner = match &blocks[..] {
        _ if body.is_empty() => Fragment::default(),
        [block] if block.kind == "paragraph" => nodes(&block.content)?,
        _ => {
            let lines: Vec<_> = body.split('\n').filter(|line| !line.is_empty()).collect();
            text(&lines.join(" ")).map(Fragment::from).unwrap_or_default()
        }
    };
    let nodes = text(before).into_iter().chain(inner.nodes().iter().cloned()).chain(text(after));
    Ok(Fragment::from_nodes(nodes.collect()))
}

/// What Markdown says in place of a range: in code, every character stands for itself.
pub fn inline_for(doc: &Node, range: Range, markdown: &str) -> Result<Fragment> {
    if doc.resolve(range.from)?.parent().name() != "codeBlock" {
        return inline_from_markdown(markdown);
    }
    let code = markdown.replace("\r\n", "\n").replace('\r', "\n");
    let text = (!code.is_empty()).then(|| Node::from_text(&code, Vec::new()));
    Ok(text.map(Fragment::from).unwrap_or_default())
}

/// What comes for a passage that Claude quotes and rewrites as plain words, with the bold, links and other
/// formats of the words that it takes the place of. One that is written as Markdown says what it wants.
pub fn with_formats_of(
    doc: &Node,
    range: Range,
    quote: &str,
    content: Fragment,
) -> Result<Fragment> {
    let (plain, _) = with_atoms(quote);
    if without_syntax(&plain) != plain || content.nodes().iter().any(|new| !new.marks().is_empty())
    {
        return Ok(content);
    }
    let (from, to) = (doc.resolve(range.from)?, doc.resolve(range.to)?);
    if !from.has_same_parent(&to) || !from.parent().is_textblock() {
        return Ok(content);
    }
    let old = from.parent().content().cut(from.parent_offset(), to.parent_offset());
    let mut old = tokens(&old, 0);
    old.retain(|token| !token.node.marks().iter().any(|mark| mark.name() == "suggestionInsert"));
    if old.iter().all(|token| token.key.marks().is_empty()) {
        return Ok(content);
    }
    let words = |tokens: &[Token]| -> Vec<Node> {
        tokens.iter().map(|token| token.key.with_marks(Vec::new())).collect()
    };
    let mut new = tokens(&content, 0);
    let pairs = matches_from_ends(&words(&old), &words(&new), Prefer::New);
    for (from, to) in &pairs {
        new[*to].node = new[*to].node.with_marks(old[*from].key.marks().to_vec());
    }
    for hunk in hunks(&pairs, old.len(), new.len()) {
        // Words that are only added have the formats that go on around them.
        let around = hunk.old.start.saturating_sub(1)..(hunk.old.end + 1).min(old.len());
        let gone = match &old[hunk.old.clone()] {
            [] if around.len() == 2 => &old[around],
            // At one of the ends: only when all of the passage has them.
            [] => &old[..],
            gone => gone,
        };
        let shared = gone.first().map_or(&[][..], |token| token.key.marks()).iter();
        let shared: Vec<_> = shared
            .filter(|mark| gone.iter().all(|token| token.key.marks().contains(mark)))
            .cloned()
            .collect();
        for token in &mut new[hunk.new] {
            token.node = token.node.with_marks(shared.clone());
        }
    }
    Ok(Fragment::from_nodes(new.into_iter().map(|token| token.node).collect()))
}

/// Markdown as blocks; for items of a `container`, those in the one that it starts with.
pub fn blocks_from_markdown(markdown: &str, container: Option<&str>) -> Result<Fragment> {
    if trim(markdown).is_empty() {
        return Ok(Fragment::default());
    }
    parse_blocks(markdown, container)
}

/* ---- changing as little as possible ---- */

/// A word, some spaces or one other character, with its marks, or a node that is not text.
struct Token {
    at: usize,
    node: Node,
    /// The node as it is compared: without suggestions and comments.
    key: Node,
}

impl Token {
    fn end(&self) -> usize {
        self.at + self.node.size()
    }
}

impl PartialEq for Token {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key
    }
}

fn tokens(content: &Fragment, start: usize) -> Vec<Token> {
    let mut tokens = Vec::new();
    for (offset, node) in content.with_offsets() {
        let mut at = start + offset;
        let is_own = |mark: &&Mark| {
            !matches!(mark.name(), "suggestionInsert" | "suggestionDelete" | "comment")
        };
        let key = node.with_marks(node.marks().iter().filter(is_own).cloned().collect());
        let mut add = |from: usize, to: usize| {
            let (node, key) = (node.cut(from, to), key.cut(from, to));
            let size = node.size();
            tokens.push(Token { at, node, key });
            at += size;
        };
        if !node.is_text() {
            add(0, node.size());
            continue;
        }
        let mut from = 0;
        for word in words(node.text()) {
            let to = from + doc_model::text::units(word);
            add(from, to);
            from = to;
        }
    }
    tokens
}

/// Split text into words, spaces and other characters.
pub(crate) fn words(text: &str) -> impl Iterator<Item = &str> {
    let is_word = |char: char| {
        // The vowel signs of scripts such as Devanagari are marks.
        let is_letter = char.is_alphabetic() || char.is_numeric() || is_combining_mark(char);
        is_letter || matches!(char, '_' | '\'' | '’')
    };
    let mut rest = text;
    std::iter::from_fn(move || {
        let first = rest.chars().next()?;
        let size = if is_word(first) {
            rest.find(|char| !is_word(char))
        } else if is_space(first) {
            rest.find(|char| !is_space(char))
        } else {
            Some(first.len_utf8())
        };
        let (word, after) = rest.split_at(size.unwrap_or(rest.len()));
        rest = after;
        Some(word)
    })
}

/// Where two lists of tokens differ, in a way that reads well.
fn token_hunks(old: &[Token], new: &[Token]) -> Vec<Hunk> {
    /// Word by word, a longer change is noise, and slow.
    const MOST: usize = 250_000;
    let (start, end) = same_ends(old, new);
    let (old_end, new_end) = (old.len() - end, new.len() - end);
    if (old_end - start) * (new_end - start) > MOST {
        return vec![Hunk { old: start..old_end, new: start..new_end }];
    }
    let is_space = |token: &Token| token.node.is_text() && token.node.text().chars().all(is_space);
    let mut joined: Vec<Hunk> = Vec::new();
    for hunk in hunks(&matches_from_ends(old, new, Prefer::New), old.len(), new.len()) {
        // Changes with only a space between them are one.
        if let Some(last) = joined.last_mut()
            && hunk.old.start - last.old.end <= 1
            && hunk.new.start - last.new.end <= 1
            && old[last.old.end..hunk.old.start].iter().all(is_space)
        {
            last.old.end = hunk.old.end;
            last.new.end = hunk.new.end;
        } else {
            joined.push(hunk);
        }
    }
    let changed: usize = joined.iter().map(|hunk| hunk.old.len()).sum();
    if let [first, _, .., last] = &joined[..]
        && changed * 2 > old.len()
    {
        // Most of it is new.
        return vec![Hunk {
            old: first.old.start..last.old.end,
            new: first.new.start..last.new.end,
        }];
    }
    joined
}

/// Replace inline content in one block, word by word. With `by`, all of it is one suggestion. New text
/// has the comments of the text that it is for. Gives how many changes it took.
pub fn replace_inline(
    tr: &mut Transform,
    range: Range,
    content: &Fragment,
    by: Option<&Suggestion>,
) -> Result<usize> {
    let (from, to) = (tr.doc.resolve(range.from)?, tr.doc.resolve(range.to)?);
    if !from.parent().is_textblock() || !from.has_same_parent(&to) {
        return Error::call(
            "That quote crosses a paragraph boundary. Change one paragraph at a time, or use blockId to rewrite whole blocks.",
        );
    }
    let parent = from.parent();
    if let Some(by) = by
        && has_attribute(parent)
    {
        // Words in code cannot be marked: the whole block is proposed, as it would be.
        let old = parent.content();
        let (before, after) =
            (old.cut(0, from.parent_offset()), old.cut(to.parent_offset(), old.size()));
        let nodes = [&before, content, &after].into_iter().flat_map(Fragment::nodes);
        let new = Fragment::from_nodes(nodes.cloned().collect());
        if new == *old {
            return Ok(0);
        }
        let (start, end) = (from.before(from.depth()), from.after(from.depth()));
        let attrs = parent.attrs().with("bid", Value::Null).with("suggestion", Value::Null);
        let new = parent.with_attrs(attrs).with_content(new);
        suggest_delete(tr, start, end, by)?;
        suggest_insert_blocks(tr, end, &new.into(), by)?;
        return Ok(1);
    }
    let old = parent.content().cut(from.parent_offset(), to.parent_offset());
    let (old, new) = (tokens(&old, range.from), tokens(content, 0));
    let hunks = token_hunks(&old, &new);
    // The last one first, so that the others stay where they are.
    for hunk in hunks.iter().rev() {
        let start = old.get(hunk.old.start).map_or(range.to, |token| token.at);
        let gone = &old[hunk.old.clone()];
        let end = gone.last().map_or(start, Token::end);
        let marks = gone.first().map_or(&[][..], |token| token.node.marks());
        let nodes = new[hunk.new.clone()].iter().map(|token| {
            let comments = marks.iter().filter(|mark| mark.name() == "comment");
            let marks = token.node.marks().to_vec();
            token.node.with_marks(comments.fold(marks, |marks, comment| comment.add_to(&marks)))
        });
        let nodes = Fragment::from_nodes(nodes.collect());
        match by {
            Some(by) => suggest_replace(tr, start, end, &nodes, by)?,
            None => tr.replace_with(start, end, nodes)?,
        }
    }
    Ok(hunks.len())
}

/// A block without its ids and suggestions, to compare.
fn without_ids(node: &Node) -> Node {
    let attrs = node.attrs().with("bid", Value::Null).with("suggestion", Value::Null);
    let children = node.children().iter().map(without_ids);
    node.with_attrs(attrs).with_content(Fragment::from_nodes(children.collect()))
}

/// Whether two blocks are the same but for their content, so that only that has to change.
fn can_become(old: &Node, new: &Node) -> bool {
    let is_same = |name: &str| old.attrs().get(name) == new.attrs().get(name);
    if old.name() != new.name() || old.is_leaf() {
        return false;
    }
    if old.is_textblock() {
        return match old.name() {
            "heading" => is_same("level"),
            "codeBlock" => is_same("language"),
            _ => true,
        };
    }
    if !old.attrs().map().keys().all(|name| name == "bid" || is_same(name)) {
        return false;
    }
    // Cells are not added to a row or taken from it one by one: that is another table.
    let columns = |table: &Node| table.children().iter().map(|row| row.children().len()).max();
    match old.name() {
        "tableRow" => {
            let mut cells = old.children().iter().zip(new.children());
            old.children().len() == new.children().len()
                && cells.all(|(old, new)| can_become(old, new))
        }
        "table" => columns(old) == columns(new),
        _ => true,
    }
}

/// How many words two paragraphs or headings have in common, in the same order, when that is so many that
/// one reads as a change of the other.
fn likeness(old: &Node, new: &Node) -> usize {
    if !old.is_textblock() || has_attribute(old) || !can_become(old, new) {
        return 0;
    }
    let words = |node: &Node| {
        let mut words = tokens(node.content(), 0);
        words.retain(|word| !word.node.is_text() || !word.node.text().chars().all(is_space));
        words
    };
    let (old, new) = (words(old), words(new));
    /// Comparing longer ones takes too long.
    const MOST: usize = 250_000;
    if old.len() * new.len() > MOST {
        return 0;
    }
    let same = matches(&old, &new, Prefer::New).len();
    if same * 2 > old.len().min(new.len()) { same } else { 0 }
}

/// Which blocks become which, in order, so that they have the most words in common.
pub(crate) fn pairs_by_likeness(old: &[(usize, Node)], new: &[Node]) -> Vec<(usize, usize)> {
    /// More blocks than a person would follow one by one.
    const MOST: usize = 400;
    if old.len() * new.len() > MOST {
        return Vec::new();
    }
    let alike: Vec<Vec<usize>> =
        old.iter().map(|(_, old)| new.iter().map(|new| likeness(old, new)).collect()).collect();
    // The most from each place on, from the end.
    let mut best = vec![vec![0; new.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            let both = if alike[i][j] > 0 { alike[i][j] + best[i + 1][j + 1] } else { 0 };
            best[i][j] = both.max(best[i + 1][j]).max(best[i][j + 1]);
        }
    }
    let (mut i, mut j, mut pairs) = (0, 0, Vec::new());
    while i < old.len() && j < new.len() {
        if alike[i][j] > 0 && best[i][j] == alike[i][j] + best[i + 1][j + 1] {
            pairs.push((i, j));
            (i, j) = (i + 1, j + 1);
        } else if best[i][j] == best[i + 1][j] {
            i += 1;
        } else {
            j += 1;
        }
    }
    pairs
}

/// Replace blocks next to each other. Those that are the same stay, in those of the same kind only the
/// words change, and the others are deleted and inserted. A comment on words that go moves to the same
/// words where they come again, as when paragraphs are joined. Gives how many changes it took.
pub fn replace_blocks(
    tr: &mut Transform,
    range: Range,
    blocks: &[Node],
    by: Option<&Suggestion>,
) -> Result<usize> {
    let comments = comments_in(&tr.doc, range);
    let first = tr.mapping.len();
    let changes = replace_blocks_only(tr, range, blocks, by)?;
    let range = Range {
        from: tr.mapping.before_since(first, range.from),
        to: tr.mapping.after_since(first, range.to),
    };
    carry_comments(tr, range, &comments)?;
    Ok(changes)
}

/// The comments on words of one block, with those words.
pub(crate) fn comments_in(doc: &Node, range: Range) -> Vec<(Mark, String)> {
    let mut comments: Vec<(Mark, String, usize)> = Vec::new();
    let mut block = 0;
    doc.visit_between(range.from, range.to, |Visit { node, .. }| {
        block += usize::from(node.is_textblock());
        for mark in node.marks().iter().filter(|mark| mark.name() == "comment" && node.is_text()) {
            match comments.iter_mut().find(|(known, ..)| known == mark) {
                Some((_, words, at)) if *at == block => words.push_str(node.text()),
                // It goes over several blocks.
                Some((_, words, _)) => words.clear(),
                None => comments.push((mark.clone(), node.text().into(), block)),
            }
        }
        true
    });
    comments.retain(|(_, words, _)| !words.is_empty());
    comments.into_iter().map(|(mark, words, _)| (mark, words)).collect()
}

pub(crate) fn carry_comments(
    tr: &mut Transform,
    range: Range,
    comments: &[(Mark, String)],
) -> Result<()> {
    let is_kept = |doc: &Node, range: Range, wanted: &Mark| {
        let mut is_kept = false;
        doc.visit_between(range.from, range.to, |Visit { node, .. }| {
            let marks = node.marks();
            is_kept |= marks.contains(wanted)
                && !marks.iter().any(|mark| mark.name() == "suggestionDelete");
            !is_kept
        });
        is_kept
    };
    for (comment, words) in comments {
        if is_kept(&tr.doc, range, comment) {
            continue;
        }
        let index = TextIndex::new(&tr.doc);
        let words = units(words);
        let places = find_all(&index.text, &words).map(|at| index.range(at, at + words.len()));
        let is_free = |from: usize, to: usize| {
            let mut is_free = from >= range.from && to <= range.to;
            tr.doc.visit_between(from, to, |Visit { node, .. }| {
                is_free &= !node.marks().iter().any(|mark| mark.name() == "suggestionDelete")
                    && of_block(node).is_none_or(|(kind, _)| kind == Kind::Insert);
                is_free
            });
            is_free
        };
        let places: Vec<_> = places.filter(|(from, to)| is_free(*from, *to)).collect();
        if let [(from, to)] = places[..] {
            tr.add_mark(from, to, comment)?;
        }
    }
    Ok(())
}

pub(crate) fn replace_blocks_only(
    tr: &mut Transform,
    range: Range,
    blocks: &[Node],
    by: Option<&Suggestion>,
) -> Result<usize> {
    let mut old: Vec<(usize, Node)> = Vec::new();
    tr.doc.visit_between(range.from, range.to, |visit| {
        let Visit { node, at, .. } = visit;
        let is_whole = at >= range.from && visit.end() <= range.to;
        if is_whole {
            old.push((at, node.clone()));
        }
        !is_whole
    });
    let old_keys: Vec<_> = old.iter().map(|(_, node)| without_ids(node)).collect();
    let new_keys: Vec<_> = blocks.iter().map(without_ids).collect();
    // Each cell of a row stays in its column.
    let in_row =
        old.first().is_some_and(|(_, node)| matches!(node.name(), "tableCell" | "tableHeader"));
    let pairs = if in_row {
        let columns = 0..old_keys.len().min(new_keys.len());
        columns.filter(|at| old_keys[*at] == new_keys[*at]).map(|at| (at, at)).collect()
    } else {
        matches(&old_keys, &new_keys, Prefer::New)
    };
    let mut changes = 0;
    for hunk in hunks(&pairs, old.len(), blocks.len()).into_iter().rev() {
        let (gone, new) = (&old[hunk.old.clone()], &blocks[hunk.new]);
        let end = gone.last().map(|(at, node)| at + node.size());
        let end = end.or_else(|| old.get(hunk.old.start).map(|(at, _)| *at)).unwrap_or(range.to);
        let mut both = gone.iter().zip(new);
        if gone.len() == new.len() && both.all(|((_, old), new)| can_become(old, new)) {
            for ((at, node), new) in gone.iter().zip(new).rev() {
                changes += rewrite_block(tr, *at, node, new, by)?;
            }
            continue;
        }
        // From the end: a block that becomes another, and before that what is after it.
        let mut left = (gone.len(), new.len());
        let mut end = end;
        for (i, j) in pairs_by_likeness(gone, new).into_iter().rev() {
            changes += swap_blocks(tr, end, &gone[i + 1..left.0], &new[j + 1..left.1], by)?;
            let (at, node) = &gone[i];
            changes += rewrite_block(tr, *at, node, &new[j], by)?;
            (left, end) = ((i, j), *at);
        }
        changes += swap_blocks(tr, end, &gone[..left.0], &new[..left.1], by)?;
    }
    Ok(changes)
}

/// Change what is in a block, for one that is the same otherwise.
fn rewrite_block(
    tr: &mut Transform,
    at: usize,
    old: &Node,
    new: &Node,
    by: Option<&Suggestion>,
) -> Result<usize> {
    let inside = Range { from: at + 1, to: at + old.size() - 1 };
    if old.is_textblock() {
        replace_inline(tr, inside, new.content(), by)
    } else {
        replace_blocks_only(tr, inside, new.children(), by)
    }
}

/// Delete blocks that end at a position, and insert others there.
fn swap_blocks(
    tr: &mut Transform,
    end: usize,
    gone: &[(usize, Node)],
    new: &[Node],
    by: Option<&Suggestion>,
) -> Result<usize> {
    if gone.is_empty() && new.is_empty() {
        return Ok(0);
    }
    let start = gone.first().map_or(end, |(at, _)| *at);
    let new = Fragment::from_nodes(new.to_vec());
    let Some(by) = by else {
        tr.replace_with(start, end, new)?;
        return Ok(1);
    };
    let first = tr.mapping.len();
    if end > start {
        suggest_delete(tr, start, end, by)?;
    }
    if !new.is_empty() {
        let at = tr.mapping.after_since(first, end);
        suggest_insert_blocks(tr, at, &new, by)?;
    }
    Ok(1)
}

/// Move blocks next to each other to another place between blocks, with the comments on them. A suggestion
/// takes them out in one place and puts them in at the other.
pub fn move_blocks(
    tr: &mut Transform,
    range: Range,
    to: usize,
    by: Option<&Suggestion>,
) -> Result<()> {
    if to >= range.from && to <= range.to {
        return Error::call("Those blocks are there already.");
    }
    let place = tr.doc.resolve(range.from)?;
    let start = place.start(place.depth());
    let blocks = place.parent().content().cut(range.from - start, range.to - start);
    let target = tr.doc.resolve(to)?;
    let index = target.index(target.depth());
    if target.parent().is_textblock() || !target.parent().can_replace(index, index, blocks.nodes())
    {
        return Error::call(
            "Those blocks cannot go there. Name a block of the same kind of place.",
        );
    }
    let first = tr.mapping.len();
    match by {
        Some(by) => {
            let copies = blocks.nodes().iter().map(without_block_ids).collect();
            suggest_insert_blocks(tr, to, &Fragment::from_nodes(copies), by)?;
        }
        None => tr.insert(to, blocks)?,
    }
    let from = tr.mapping.after_since(first, range.from);
    let end = tr.mapping.before_since(first, range.to);
    match by {
        Some(by) => suggest_delete(tr, from, end, by)?,
        None => delete(tr, from, end)?,
    }
    Ok(())
}

/// A copy, which gets ids of its own.
pub fn without_block_ids(node: &Node) -> Node {
    let node = node.with_attrs(node.attrs().with("bid", Value::Null));
    if node.is_textblock() || node.is_leaf() {
        return node;
    }
    let children = node.children().iter().map(without_block_ids).collect();
    node.with_content(Fragment::from_nodes(children))
}

/// What is in a block that has no text, in words, so that an outline tells one diagram from another.
pub fn atom_preview(node: &Node) -> String {
    let text = |name: &str| trim(node.attrs().text(name)).to_owned();
    let some = |text: String| Some(text).filter(|text| !text.is_empty());
    let quoted = |name: &str| some(text(name)).map(|text| format!("\"{text}\""));
    let parts = match node.name() {
        "diagram" => vec![some(text("id")).map(|id| format!("id {id}")), quoted("alt")],
        "chart" => {
            let data = match (text("src"), text("data").matches('\n').count()) {
                (src, _) if !src.is_empty() => Some(format!("from {src}")),
                (_, 0) => None,
                (_, rows) => Some(format!("{rows} rows")),
            };
            vec![quoted("title"), some(text("kind")), data]
        }
        "image" => vec![quoted("alt").or_else(|| some(text("src")))],
        "embed" => {
            let html = some(text("html")).map(|_| "inline HTML".into());
            vec![some(text("src")).or(html), some(text("view"))]
        }
        _ => Vec::new(),
    };
    parts.into_iter().flatten().collect::<Vec<_>>().join(", ")
}
