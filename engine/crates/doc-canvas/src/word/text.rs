//! The text of the document, to compare with what comes back from Word.

use super::read::{Char, OBJECT, State};
use doc_live::{Prefer, matches, same_ends};
use doc_model::{Node, Visit};

/// A paragraph, a heading, or code.
#[derive(Clone, Copy, Debug)]
pub struct Block<'a> {
    pub bid: &'a str,
    pub at: usize,
    pub node: &'a Node,
}

impl Block<'_> {
    pub fn end(&self) -> usize {
        self.at + self.node.size()
    }
}

pub fn textblocks(doc: &Node) -> Vec<Block<'_>> {
    let mut blocks = Vec::new();
    doc.visit(|Visit { node, at, .. }| {
        let bid = node.attrs().text("bid");
        if node.is_textblock() && !bid.is_empty() {
            blocks.push(Block { bid, at, node });
        }
        // Notes are in another part of a Word file.
        !node.is_textblock() && node.name() != "footnoteDef"
    });
    blocks
}

/// What an open suggestion does with a letter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Open {
    No,
    New,
    Gone,
}

/// A letter of a block, and where it is in the document.
#[derive(Clone, Copy, Debug)]
pub struct Letter {
    pub char: char,
    pub at: usize,
    pub open: Open,
}

impl Letter {
    pub fn end(&self) -> usize {
        self.at + if self.char == OBJECT || self.char == '\n' { 1 } else { self.char.len_utf16() }
    }
}

pub fn letters(block: &Block) -> Vec<Letter> {
    let mut letters = Vec::new();
    let mut at = block.at + 1;
    let is_code = block.node.name() == "codeBlock";
    for node in block.node.children() {
        let has = |name: &str| node.marks().iter().any(|mark| mark.name() == name);
        let open = match (has("suggestionInsert"), has("suggestionDelete")) {
            (true, _) => Open::New,
            (_, true) => Open::Gone,
            _ => Open::No,
        };
        if node.is_text() {
            for char in node.text().chars() {
                // A line that ends in the text goes on. In code it ends.
                let shown = if char == '\n' && !is_code { ' ' } else { char };
                letters.push(Letter { char: shown, at, open });
                at += char.len_utf16();
            }
        } else {
            let char = if node.name() == "hardBreak" { '\n' } else { OBJECT };
            letters.push(Letter { char, at, open });
            at += node.size();
        }
    }
    letters
}

/// The text of a block without what is only suggested.
pub fn original(node: &Node) -> String {
    let letters = letters(&Block { bid: "", at: 0, node });
    letters.iter().filter(|letter| letter.open != Open::New).map(|letter| letter.char).collect()
}

/// Which letter of the document each letter of the file is. `None` when they are too long to compare and too
/// different.
pub fn align(file: &[Char], doc: &[Letter]) -> Option<Vec<Option<usize>>> {
    const MOST: usize = 9_000_000;
    let mut places = vec![None; file.len()];
    let olds: Vec<usize> = (0..file.len()).filter(|at| !file[*at].state.is_new()).collect();
    let nows: Vec<usize> = (0..doc.len()).filter(|at| doc[*at].open != Open::New).collect();
    let old: Vec<char> = olds.iter().map(|at| file[*at].char).collect();
    let now: Vec<char> = nows.iter().map(|at| doc[*at].char).collect();
    let (start, end) = same_ends(&old, &now);
    let (old, now) = (&old[start..old.len() - end], &now[start..now.len() - end]);
    if old.len().saturating_mul(now.len()) > MOST {
        return None;
    }
    let pairs = (0..start).map(|at| (at, at));
    let pairs = pairs
        .chain(matches(old, now, Prefer::New).into_iter().map(|(i, j)| (start + i, start + j)));
    let ends = (0..end).map(|at| (olds.len() - end + at, nows.len() - end + at));
    for (i, j) in pairs.chain(ends) {
        places[olds[i]] = Some(nows[j]);
    }
    // What the document has already of what is new in the file: it was taken, or it is suggested.
    let mut at = 0;
    while at < file.len() {
        if places[at].is_some() || file[at].state.is_gone() {
            at += 1;
            continue;
        }
        let is_same = |other: usize| {
            places[other].is_none()
                && file[other].state.is_new() == file[at].state.is_new()
                && !file[other].state.is_gone()
        };
        let stop = (at..file.len()).find(|other| !is_same(*other)).unwrap_or(file.len());
        let from = places[..at].iter().rev().flatten().next().map_or(0, |place| place + 1);
        let to = places[stop..].iter().flatten().next().copied().unwrap_or(doc.len());
        let words = stop - at;
        let found = (from..=to.saturating_sub(words).max(from)).find(|from| {
            from + words <= to
                && (0..words).all(|next| doc[from + next].char == file[at + next].char)
        });
        if let Some(found) = found {
            (0..words).for_each(|next| places[at + next] = Some(found + next));
        }
        at = stop;
    }
    Some(places)
}

/// The place in the document between two letters of the file, when it is known. `before` is the last letter
/// before it.
pub fn gap(
    places: &[Option<usize>],
    file: &[Char],
    doc: &[Letter],
    at: usize,
    block: &Block,
) -> Option<usize> {
    let inside = |at: usize| at.clamp(block.at + 1, block.end() - 1);
    // New letters of someone else can be in between.
    let is_there = |at: &usize| {
        places[*at].is_some() || file[*at].state == State::Kept || file[*at].state.is_gone()
    };
    let before = (0..at).rev().find(is_there);
    let after = (at..file.len()).find(is_there);
    let place = |at: usize| places[at].map(|at| doc[at]);
    match (before, after) {
        (None, None) => Some(inside(block.at + 1)),
        (Some(before), None) => place(before).map(|letter| letter.end()),
        (None, Some(after)) => place(after).map(|letter| letter.at),
        (Some(before), Some(after)) => match (places[before], places[after]) {
            (Some(before), Some(after)) if before < after => {
                // Between them can only be what is suggested.
                let is_free = doc[before + 1..after].iter().all(|letter| letter.open == Open::New);
                is_free.then(|| doc[before].end())
            }
            _ => None,
        },
    }
}
