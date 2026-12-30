//! Where a comment or a suggestion is in the text, so that it can be found again after the text around
//! it changed.

use doc_model::Node;
use serde::{Deserialize, Serialize};

/// How much text on each side an anchor has.
const CONTEXT: usize = 32;
/// Stands for a node that is not text, such as an image or a footnote.
pub(crate) const OBJECT: char = '\u{fffc}';
const NEWLINE: u16 = b'\n' as u16;

/// The text that is meant, with some of what is around it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Anchor {
    /// Empty for a point between two characters.
    pub quote: String,
    pub prefix: String,
    pub suffix: String,
    /// For a comment on a part of a diagram. The quote is then empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<AnchorPart>,
}

/// A part of a diagram that has a name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnchorPart {
    /// The id of the diagram.
    pub diagram: String,
    pub name: String,
    /// The words on the part when the comment was made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// The text of a document, with a line for each block, and where each unit of it is in the document.
pub struct TextIndex {
    /// In UTF-16, as positions count.
    pub text: Vec<u16>,
    /// The position before each unit of text, and that of the end.
    positions: Vec<usize>,
}

impl TextIndex {
    pub fn new(doc: &Node) -> Self {
        let mut index = Self { text: Vec::new(), positions: Vec::new() };
        let mut last_end = 0;
        index.add_children(doc, 0, &mut last_end);
        index.positions.push(last_end);
        index
    }

    fn add_children(&mut self, node: &Node, start: usize, last_end: &mut usize) {
        let mut at = start;
        for child in node.children() {
            self.add(child, at, last_end);
            at += child.size();
        }
    }

    fn add(&mut self, node: &Node, at: usize, last_end: &mut usize) {
        if node.is_text() {
            self.positions.extend(at..at + node.size());
            self.text.extend(node.text().encode_utf16());
            *last_end = at + node.size();
        } else if node.is_leaf() {
            if !node.is_inline() {
                self.start_line(*last_end);
            }
            self.positions.push(at);
            self.text.push(OBJECT as u16);
            *last_end = at + 1;
        } else {
            if node.is_textblock() {
                self.start_line(*last_end);
                *last_end = at + 1;
            }
            self.add_children(node, at + 1, last_end);
        }
    }

    fn start_line(&mut self, last_end: usize) {
        if !self.text.is_empty() {
            self.positions.push(last_end);
            self.text.push(NEWLINE);
        }
    }

    /// The first offset in the text that is at or after a position.
    pub fn offset(&self, at: usize) -> usize {
        self.positions.partition_point(|position| *position < at).min(self.positions.len() - 1)
    }

    /// The positions around a part of the text.
    pub fn range(&self, from: usize, to: usize) -> (usize, usize) {
        let start = self.positions[from];
        (start, if to > from { self.positions[to - 1] + 1 } else { start })
    }

    /// The anchor of what is between two positions.
    pub fn anchor(&self, from: usize, to: usize) -> Anchor {
        let start = self.offset(from);
        make_anchor(&self.text, start, start.max(self.offset(to)))
    }

    /// The anchor of a point between two blocks: the end of the text before it.
    pub fn block_point(&self, at: usize) -> Anchor {
        let mut offset = self.offset(at);
        if offset > 0 && self.text[offset - 1] == NEWLINE {
            offset -= 1;
        }
        make_anchor(&self.text, offset, offset)
    }

    /// The positions of the text that an anchor means.
    pub fn locate(&self, anchor: &Anchor) -> Option<(usize, usize)> {
        find_anchor(&self.text, anchor).map(|(from, to)| self.range(from, to))
    }
}

pub fn make_anchor(text: &[u16], from: usize, to: usize) -> Anchor {
    let is_low = |at: usize| text.get(at).is_some_and(|unit| (0xDC00..0xE000).contains(unit));
    // Never half a character.
    let mut start = from.saturating_sub(CONTEXT);
    start += usize::from(start < from && is_low(start));
    let mut end = (to + CONTEXT).min(text.len());
    end -= usize::from(end > to && is_low(end));
    let part = |from: usize, to: usize| String::from_utf16_lossy(&text[from..to]);
    Anchor { quote: part(from, to), prefix: part(start, from), suffix: part(to, end), part: None }
}

pub(crate) fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

/// Where a part starts in the text, at or after `from`.
pub(crate) fn find(text: &[u16], part: &[u16], from: usize) -> Option<usize> {
    let Some(first) = part.first() else { return Some(from.min(text.len())) };
    let last = text.len().checked_sub(part.len())?;
    let mut at = from;
    while at <= last {
        at += text[at..=last].iter().position(|unit| unit == first)?;
        if text[at..].starts_with(part) {
            return Some(at);
        }
        at += 1;
    }
    None
}

/// Every place where a part starts in the text; they can overlap.
pub(crate) fn find_all(text: &[u16], part: &[u16]) -> impl Iterator<Item = usize> {
    std::iter::successors(find(text, part, 0), |at| find(text, part, at + 1))
}

/// Find the text that an anchor means. When it is there more than once, it is the one with the most of
/// the same text around it.
pub fn find_anchor(text: &[u16], anchor: &Anchor) -> Option<(usize, usize)> {
    let [quote, prefix, suffix] = [&anchor.quote, &anchor.prefix, &anchor.suffix].map(|t| units(t));
    if quote.is_empty() {
        let point = |at: usize| (at, at);
        if prefix.is_empty() && suffix.is_empty() {
            return Some(point(0));
        }
        let both = [&prefix[..], &suffix[..]].concat();
        return find(text, &both, 0)
            .map(|at| at + prefix.len())
            .or_else(|| end_of_tail(text, &prefix))
            .or_else(|| {
                let start = &suffix[..suffix.len().min(12)];
                if start.is_empty() { None } else { find(text, start, 0) }
            })
            .map(point);
    }
    let mut best: Option<(usize, usize)> = None;
    for at in find_all(text, &quote) {
        let before = text[..at].iter().rev().zip(prefix.iter().rev());
        let after = text[at + quote.len()..].iter().zip(&suffix);
        let score =
            before.take_while(|(a, b)| a == b).count() + after.take_while(|(a, b)| a == b).count();
        if best.is_none_or(|(_, most)| score > most) {
            best = Some((at, score));
        }
    }
    best.map(|(at, _)| (at, at + quote.len()))
}

/// Where the longest end of `prefix` that is in the text ends; short ends do not count.
fn end_of_tail(text: &[u16], prefix: &[u16]) -> Option<usize> {
    let shortest = prefix.len().clamp(1, 8);
    (shortest..=prefix.len())
        .rev()
        .find_map(|size| find(text, &prefix[prefix.len() - size..], 0).map(|at| at + size))
}
