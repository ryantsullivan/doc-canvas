//! What someone changed in a Word document, one change at a time.

use super::key::{Key, hash};
use super::read::{By, Char, List, OBJECT, Para, Returned, State};
use super::text::{Block, Letter, Open, letters, original, textblocks};
use doc_live::{Prefer, hunks, matches_from_ends};
use doc_model::Node;
use std::collections::HashSet;
use std::ops::Range;
use std::sync::Arc;

/// Paragraphs are named by their places in the file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum What {
    /// Letters next to each other in one paragraph that come or go.
    Words {
        para: usize,
        chars: Range<usize>,
    },
    New(Vec<usize>),
    Gone(Vec<usize>),
    /// Paragraphs that are split or joined, with every other change in them.
    Shape(Vec<usize>),
}

#[derive(Clone, Debug)]
pub struct Change {
    pub by: By,
    pub what: What,
}

/// Words, spaces and signs, to compare texts by.
fn words(text: &[char]) -> Vec<&[char]> {
    fn kind(char: char) -> u8 {
        match char {
            OBJECT => 3,
            _ if char.is_alphanumeric() => 0,
            _ if char.is_whitespace() => 1,
            _ => 2,
        }
    }
    text.chunk_by(|one, next| kind(*one) == kind(*next) && kind(*one) < 2).collect()
}

/// Two texts of a paragraph that may be the same one, with some words changed.
fn is_alike(one: &str, other: &str) -> bool {
    let set = |text: &str| -> HashSet<String> {
        let words = text.split(|char: char| !char.is_alphanumeric());
        words.filter(|word| !word.is_empty()).map(str::to_lowercase).collect()
    };
    let (one, other) = (set(one), set(other));
    one.intersection(&other).count() * 2 > one.len().max(other.len())
}

/// A text without its pictures and other things, which programs write in their own ways.
pub fn words_of(text: &str) -> String {
    text.replace(OBJECT, "").trim().to_owned()
}

fn was(para: &Para) -> String {
    para.chars.iter().filter(|char| !char.state.is_new()).map(|char| char.char).collect()
}

/// Know the paragraphs of a file without our bookmarks by their text. Gives whether there were some.
fn know_by_text(paras: &mut [Para], blocks: &[Block]) -> bool {
    let texts: Vec<String> = paras.iter().map(|para| was(para).trim().to_owned()).collect();
    let known: Vec<String> =
        blocks.iter().map(|block| original(block.node).trim().to_owned()).collect();
    let mut pairs = matches_from_ends(&texts, &known, Prefer::New);
    pairs.retain(|(at, _)| !texts[*at].is_empty());
    let is_any = !pairs.is_empty();
    let mut more = Vec::new();
    for gap in hunks(&pairs, texts.len(), known.len()) {
        let mut next = gap.new.start;
        for at in gap.old {
            let found = (next..gap.new.end).find(|block| is_alike(&texts[at], &known[*block]));
            if let Some(block) = found {
                more.push((at, block));
                next = block + 1;
            }
        }
    }
    for (at, block) in pairs.into_iter().chain(more) {
        let (bid, none) = (blocks[block].bid.to_owned(), String::new());
        paras[at].key = Some(Key { bid, in_file: none.clone(), in_doc: none });
    }
    paras.iter_mut().for_each(|para| para.is_ours = true);
    is_any
}

/// Write what changed without being tracked as if Word had tracked it. That is only known for a block that is
/// still as it was when it was exported. Gives `false` when a change cannot be told.
fn track_words(para: &mut Para, block: &Block, by: &Arc<By>) -> bool {
    let doc: Vec<Letter> =
        letters(block).into_iter().filter(|letter| letter.open != Open::New).collect();
    let olds: Vec<usize> =
        (0..para.chars.len()).filter(|at| !para.chars[*at].state.is_new()).collect();
    let file: Vec<char> = olds.iter().map(|at| para.chars[*at].char).collect();
    let now: Vec<char> = doc.iter().map(|letter| letter.char).collect();
    let (file_words, doc_words) = (words(&file), words(&now));
    if file_words.len().saturating_mul(doc_words.len()) > 9_000_000 {
        return false;
    }
    let pairs = matches_from_ends(&doc_words, &file_words, Prefer::New);
    let starts = |words: &[&[char]]| {
        let ends = words.iter().scan(0, |at, word| {
            *at += word.len();
            Some(*at)
        });
        [0].into_iter().chain(ends).collect::<Vec<usize>>()
    };
    let (file_at, doc_at) = (starts(&file_words), starts(&doc_words));
    // Changes with only a space between them read better as one.
    let mut found: Vec<(Range<usize>, Range<usize>)> = Vec::new();
    for hunk in hunks(&pairs, doc_words.len(), file_words.len()) {
        let old = doc_at[hunk.old.start]..doc_at[hunk.old.end];
        let new = file_at[hunk.new.start]..file_at[hunk.new.end];
        match found.last_mut() {
            Some((before, last)) if now[before.end..old.start].iter().all(|char| *char == ' ') => {
                before.end = old.end;
                last.end = new.end;
            }
            _ => found.push((old, new)),
        }
    }
    let has_object = |text: &[char]| text.contains(&OBJECT);
    let mut is_told = true;
    for (old, mut new) in found.into_iter().rev() {
        // The box of a task is before its text.
        let is_object = |text: &[char]| text.first() == Some(&OBJECT);
        while is_object(&file[new.clone()]) && !is_object(&now[old.clone()]) {
            new.start += 1;
        }
        if old.is_empty() && new.is_empty() {
            continue;
        }
        // A formula or a chip reads another way in Word.
        if has_object(&now[old.clone()]) {
            continue;
        }
        if has_object(&file[new.clone()]) {
            let text = |chars: &[char]| words_of(&chars.iter().collect::<String>());
            is_told &= text(&now[old.clone()]) == text(&file[new.clone()]);
            continue;
        }
        if doc[old.clone()].iter().all(|letter| letter.open == Open::Gone) && new.is_empty() {
            continue;
        }
        for at in new.clone() {
            let char = &mut para.chars[olds[at]];
            if char.state == State::Kept {
                char.state = State::New(by.clone());
            }
        }
        let place = olds.get(new.start).copied().unwrap_or(para.chars.len());
        let look = para
            .chars
            .get(place)
            .or(para.chars.last())
            .map(|char| char.look.clone())
            .unwrap_or_default();
        let gone = now[old].iter().map(|char| Char {
            char: *char,
            state: State::Gone(by.clone()),
            look: look.clone(),
        });
        para.chars.splice(place..place, gone);
    }
    is_told
}

/// Paragraphs that came or went without being tracked.
fn track_paras(
    paras: &mut Vec<Para>,
    blocks: &[Block],
    sent: &[(String, String)],
    by: &Arc<By>,
    both: &mut Vec<String>,
) {
    for at in 0..paras.len() {
        // The second half of one that was split has no bookmark either.
        let is_half = at > 0 && paras[at - 1].end.is_new();
        let para = &mut paras[at];
        if para.is_ours
            || is_half
            || para.chars.is_empty()
            || para.chars.iter().any(|char| char.state != State::Kept)
        {
            continue;
        }
        para.chars.iter_mut().for_each(|char| char.state = State::New(by.clone()));
        if para.end == State::Kept {
            para.end = State::New(by.clone());
        }
    }
    let there: HashSet<String> =
        paras.iter().filter_map(|para| Some(para.key.as_ref()?.bid.clone())).collect();
    // Each goes after the one that came before it.
    let mut at = 0;
    for (bid, sent) in sent {
        if there.contains(bid) {
            let is_it = |para: &Para| para.key.as_ref().is_some_and(|key| key.bid == *bid);
            at = paras.iter().position(is_it).map_or(at, |at| at + 1);
            continue;
        }
        let Some(block) = blocks.iter().find(|block| block.bid == bid) else { continue };
        let text = original(block.node);
        if text.is_empty() {
            continue;
        }
        if hash(&text, 3) != *sent {
            both.push(format!("(deleted) {text}"));
            continue;
        }
        let char = |char| Char { char, state: State::Gone(by.clone()), look: Arc::default() };
        let key = Key { bid: bid.clone(), in_file: String::new(), in_doc: String::new() };
        let gone = Para {
            key: Some(key),
            is_ours: true,
            chars: text.chars().map(char).collect(),
            end: State::Gone(by.clone()),
            ..Para::default()
        };
        paras.insert(at, gone);
        at += 1;
    }
}

/// Find the blocks of the file in the document. Gives `false` when none are there.
pub fn know(file: &mut Returned, doc: &Node) -> bool {
    let is_any = know_blocks(file, doc);
    for para in &mut file.paras {
        let block = para.key.as_ref().and_then(|key| doc_live::find_block(doc, &key.bid));
        para.is_code = block.is_some_and(|(_, node)| node.name() == "codeBlock");
    }
    is_any
}

fn know_blocks(file: &mut Returned, doc: &Node) -> bool {
    let blocks = textblocks(doc);
    if !file.paras.iter().any(|para| para.key.is_some()) {
        return know_by_text(&mut file.paras, &blocks);
    }
    // A block that was rewritten in the file on disk is another one now. It is where the old one was.
    let place = |para: &Para| {
        let bid = &para.key.as_ref()?.bid;
        blocks.iter().position(|block| block.bid == bid)
    };
    let places: Vec<Option<usize>> = file.paras.iter().map(place).collect();
    let mut next = 0;
    for (at, para) in file.paras.iter_mut().enumerate() {
        if let Some(place) = places[at] {
            next = place + 1;
            continue;
        }
        let text = was(para);
        let Some(key) = &mut para.key else { continue };
        if doc_live::find_block(doc, &key.bid).is_some() {
            continue;
        }
        let end = places[at..].iter().flatten().next().copied().unwrap_or(blocks.len());
        let mut free = (next..end.max(next)).filter(|at| !places.contains(&Some(*at)));
        if let Some(found) = free.find(|at| is_alike(&text, &original(blocks[*at].node))) {
            key.bid = blocks[found].bid.into();
            next = found + 1;
        }
    }
    let is_known = |para: &Para| {
        para.key.as_ref().is_some_and(|key| doc_live::find_block(doc, &key.bid).is_some())
    };
    file.paras.iter().any(is_known) || know_by_text(&mut file.paras, &blocks)
}

/// Find what changed without being tracked. Gives the paragraphs in which it cannot be told, because the
/// document changed there too.
pub fn track(file: &mut Returned, doc: &Node) -> Vec<String> {
    let mut both = Vec::new();
    let blocks = textblocks(doc);
    // The bookmarks of a file from elsewhere, or that another program dropped, say nothing.
    if !file.paras.iter().any(|para| para.key.as_ref().is_some_and(|key| !key.in_file.is_empty())) {
        return both;
    }
    let by = Arc::new(file.saved.clone());
    track_paras(&mut file.paras, &blocks, &file.sent, &by, &mut both);
    for at in 0..file.paras.len() {
        let is_split =
            file.paras[at].end != State::Kept || at > 0 && file.paras[at - 1].end != State::Kept;
        let para = &mut file.paras[at];
        let old = was(para);
        let Some(key) = para.key.clone() else {
            // A caption or a title: it has no text of its own in the document.
            if !is_split && para.part.as_ref().is_some_and(|part| *part != hash(&words_of(&old), 5))
            {
                both.push(old);
            }
            continue;
        };
        if key.in_file.is_empty() || is_split || hash(&old, 5) == key.in_file {
            continue;
        }
        let Some(block) = blocks.iter().find(|block| block.bid == key.bid) else {
            // A picture or a formula, unless there are words in it now.
            if !words_of(&old).is_empty() {
                both.push(old);
            }
            continue;
        };
        let now = original(block.node);
        if now == old.trim_start_matches(OBJECT) {
            continue;
        }
        if hash(&now, 5) != key.in_doc || !track_words(para, block, &by) {
            both.push(old);
        }
    }
    both
}

/// Every change in the file, from the first to the last.
pub fn changes(paras: &[Para]) -> Vec<Change> {
    let mut changes: Vec<Change> = Vec::new();
    let mut at = 0;
    while at < paras.len() {
        let mut stop = at;
        while stop + 1 < paras.len()
            && paras[stop].end != State::Kept
            && paras[stop].cell == paras[stop + 1].cell
        {
            stop += 1;
        }
        in_group(paras, at..stop + 1, &mut changes);
        at = stop + 1;
    }
    // New ones go right after the block before them, so of several at one place the last goes first.
    let place = |change: &Change| match &change.what {
        What::New(list) => paras[..list[0]].iter().rposition(|para| para.key.is_some()),
        _ => None,
    };
    for run in changes.chunk_by_mut(|one, next| place(one).is_some() && place(one) == place(next)) {
        run.reverse();
    }
    changes
}

fn in_group(paras: &[Para], group: Range<usize>, changes: &mut Vec<Change>) {
    let start = group.start;
    let before = |at: usize| (at > start).then(|| &paras[at - 1].end);
    let is_new = |at: usize| {
        let para = &paras[at];
        para.key.is_none()
            && para.chars.iter().all(|char| char.state.is_new())
            && (para.end.is_new() || before(at).is_some_and(State::is_new))
    };
    let is_gone = |at: usize| {
        let para = &paras[at];
        // An empty one is such as the export puts after a table.
        (!para.chars.is_empty() || para.key.is_none())
            && para.chars.iter().all(|char| char.state.is_gone())
            && (para.end.is_gone() || before(at).is_some_and(State::is_gone))
    };
    // How many ends came and went since the last paragraph that stays.
    let (mut new, mut gone) = (0_i32, 0_i32);
    let mut stays: Vec<Vec<usize>> = Vec::new();
    for at in group {
        let para = &paras[at];
        let by = |state: Option<&State>| state.and_then(State::by).map(|by| (**by).clone());
        let first = by(para.chars.first().map(|char| &char.state)).or_else(|| by(Some(&para.end)));
        if is_new(at) || is_gone(at) {
            let is_new = is_new(at);
            *(if is_new { &mut new } else { &mut gone }) -= 1;
            if !para.chars.is_empty() {
                let by = first.unwrap_or_default();
                // Only empty ones may be between.
                let is_next = |list: &[usize]| {
                    let last = list[list.len() - 1];
                    paras[last + 1..at]
                        .iter()
                        .all(|para| para.chars.is_empty() && para.key.is_none())
                };
                match changes.last_mut() {
                    // Next to each other and by the same person: one change.
                    Some(Change { by: last, what: What::New(list) })
                        if is_new && last.name == by.name && is_next(list) =>
                    {
                        list.push(at)
                    }
                    Some(Change { by: last, what: What::Gone(list) })
                        if !is_new && last.name == by.name && is_next(list) =>
                    {
                        list.push(at)
                    }
                    _ => changes.push(Change {
                        by,
                        what: if is_new { What::New(vec![at]) } else { What::Gone(vec![at]) },
                    }),
                }
            }
        } else {
            match stays.last_mut() {
                Some(last) if new > 0 || gone > 0 => last.push(at),
                _ => stays.push(vec![at]),
            }
            (new, gone) = (0, 0);
        }
        new += i32::from(para.end.is_new());
        gone += i32::from(para.end.is_gone());
    }
    for list in stays {
        if let [para] = list[..] {
            in_para(paras, para, changes);
        } else {
            let ends = list.iter().filter_map(|at| paras[*at].end.by());
            let by = ends.map(|by| (**by).clone()).next().unwrap_or_default();
            changes.push(Change { by, what: What::Shape(list) });
        }
    }
}

fn in_para(paras: &[Para], para: usize, changes: &mut Vec<Change>) {
    let chars = &paras[para].chars;
    if paras[para].is_code {
        // Words in code cannot be marked, so all changes of it are one.
        let at = chars.iter().position(|char| char.state != State::Kept);
        let last = chars.iter().rposition(|char| char.state != State::Kept);
        if let (Some(at), Some(last)) = (at, last) {
            let by = chars[at].state.by().map(|by| (**by).clone()).unwrap_or_default();
            changes.push(Change { by, what: What::Words { para, chars: at..last + 1 } });
        }
        return;
    }
    let mut at = 0;
    while at < chars.len() {
        let Some(by) = chars[at].state.by() else {
            at += 1;
            continue;
        };
        let is_same = |char: &Char| char.state.by().is_some_and(|other| other.name == by.name);
        let stop = chars[at..]
            .iter()
            .position(|char| !is_same(char))
            .map_or(chars.len(), |more| at + more);
        changes.push(Change { by: (**by).clone(), what: What::Words { para, chars: at..stop } });
        at = stop;
    }
}

/// The words of a change, to name it by.
pub fn said(paras: &[Para], what: &What) -> (String, String) {
    let of = |chars: &[Char], is: fn(&State) -> bool| -> String {
        chars
            .iter()
            .filter(|char| is(&char.state) && char.char != OBJECT)
            .map(|char| char.char)
            .collect()
    };
    match what {
        What::Words { para, chars } => {
            let chars = &paras[*para].chars[chars.clone()];
            (of(chars, State::is_gone), of(chars, State::is_new))
        }
        What::New(list) | What::Gone(list) | What::Shape(list) => {
            let text = |is: fn(&State) -> bool| {
                let texts: Vec<_> = list.iter().map(|at| of(&paras[*at].chars, is)).collect();
                texts.join("\n")
            };
            match what {
                What::New(_) => (String::new(), text(State::is_new)),
                What::Gone(_) => (text(State::is_gone), String::new()),
                _ => (text(|state| !state.is_new()), text(|state| !state.is_gone())),
            }
        }
    }
}

/// Where a change is: the block, and the words before it as they were.
pub fn place(paras: &[Para], what: &What) -> String {
    let (at, end) = match what {
        What::Words { para, chars } => (*para, chars.start),
        What::New(list) | What::Gone(list) | What::Shape(list) => (list[0], 0),
    };
    let key = paras[..=at].iter().rev().find_map(|para| para.key.as_ref());
    let bid = key.map_or("", |key| &key.bid);
    let before = paras[at].chars[..end].iter().rev().filter(|char| !char.state.is_new());
    let before: String = before.take(20).map(|char| char.char).collect();
    format!("{bid}\n{before}")
}

/// The kind of a list, for those that come next to each other.
pub fn is_same_list(one: Option<List>, other: Option<List>) -> bool {
    one.is_some() && one.map(|list| list.is_ordered) == other.map(|list| list.is_ordered)
}
