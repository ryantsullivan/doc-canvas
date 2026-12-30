//! The comments of a Word document, as reviews of the kind that the page for reviewers makes.

use super::key::hash;
use super::read::{By, Note, Returned};
use super::text::{Letter, Open, align, letters};
use doc_live::{Anchor, Range, anchor_of, find_block, is_claudes_name};
use doc_model::Node;
use serde_json::{Value, json};

/// How long a comment can be, and the text that it is on.
const MOST: usize = 20_000;

fn plain(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A comment that the document has.
#[derive(Clone)]
struct Known {
    is_claudes: bool,
    name: String,
    body: String,
    /// To the second.
    time: String,
    thread: String,
    is_open: bool,
}

impl Known {
    /// Claude had another name in files from before, and an export has the one of its time.
    fn is_by(&self, name: &str) -> bool {
        self.name == name || (self.is_claudes && is_claudes_name(name))
    }
}

/// The text of the document that a comment is on.
fn place(doc: &Node, file: &Returned, note: &Note) -> Option<Range> {
    let (start, end) = note.place?;
    let mut range: Option<Range> = None;
    let mut near: Option<Range> = None;
    for (at, para) in file.paras.iter().enumerate().take(end.0 + 1).skip(start.0) {
        let Some(key) = &para.key else { continue };
        let Some((block_at, node)) = find_block(doc, &key.bid) else { continue };
        let whole = Range {
            from: block_at + usize::from(!node.is_leaf()),
            to: block_at + node.size() - usize::from(!node.is_leaf()),
        };
        if !node.is_textblock() {
            near = near.or(Some(whole));
            continue;
        }
        let block = super::text::Block { bid: &key.bid, at: block_at, node };
        let doc = letters(&block);
        let Some(places) = align(&para.chars, &doc) else { continue };
        let from = if at == start.0 { start.1 } else { 0 };
        let to = if at == end.0 { end.1.min(places.len()) } else { places.len() };
        let letter = |at: usize| {
            places[at].map(|at| doc[at]).filter(|letter: &Letter| letter.open != Open::New)
        };
        let mut on = (from.min(to)..to).filter_map(letter);
        if let Some(first) = on.next() {
            let last = on.next_back().unwrap_or(first);
            let from = range.map_or(first.at, |range| range.from);
            range = Some(Range { from, to: last.end() });
        } else if node.content().size() > 0 {
            // On words that are new, or on none: the paragraph.
            near = near.or(Some(whole));
        }
    }
    range.or(near)
}

/// The reviews with what is new in the comments of the file. Each is of one person, in the order of the file,
/// so that an answer comes after what it answers.
pub fn reviews(path: &str, doc: &Node, file: &Returned, threads: &[Value]) -> Vec<Value> {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    // The comments that the document has.
    let mut known: Vec<Known> = Vec::new();
    for thread in threads {
        for comment in thread["comments"].as_array().into_iter().flatten() {
            known.push(Known {
                name: text(&comment["author"]["name"]),
                is_claudes: comment["author"]["kind"] == "claude",
                body: plain(&text(&comment["body"])),
                time: text(&comment["createdAt"]).chars().take(19).collect(),
                thread: text(&thread["id"]),
                is_open: thread["status"] == "open",
            });
        }
    }
    // An export has only the open ones.
    known.sort_by_key(|known| !known.is_open);
    // Which of them each note is. Word can write the hours of another time zone, so what is the same but for
    // those comes second.
    let mut is_which: Vec<Option<Known>> = vec![None; file.notes.len()];
    for has_zone in [false, true] {
        for (note, which) in file.notes.iter().zip(&mut is_which) {
            if which.is_some() {
                continue;
            }
            let body = plain(&note.text);
            let time = |time: &str| -> String {
                let from = if has_zone { 13 } else { 0 };
                time.get(from..time.len().min(19)).unwrap_or_default().into()
            };
            let is_it = |known: &Known| {
                // The export can put a line before the words, about what the comment was on.
                let is_body = body == known.body || body.ends_with(&format!("” {}", known.body));
                known.is_by(&note.by.name)
                    && !known.body.is_empty()
                    && is_body
                    && time(&known.time) == time(&note.by.date)
                    && (known.is_open || !has_zone)
            };
            *which = known.iter().position(is_it).map(|at| known.remove(at));
        }
    }
    // The same each time that this file is read, so that a second import does nothing.
    let last = file.notes.iter().map(|note| &note.by.date).max();
    let last = Some(&file.saved.date).filter(|date| !date.is_empty()).or(last);
    let last = last.filter(|date| !date.is_empty());
    let saved = last.map_or("2000-01-01T00:00:00Z", |date| date);
    let mut ids: Vec<Option<String>> = Vec::new();
    let mut made: Vec<String> = Vec::new();
    let mut reviews: Vec<Value> = Vec::new();
    let mut add = |by: &By, what: &str, value: Value| {
        if reviews.last().is_none_or(|review| review["reviewer"] != by.name) {
            reviews.push(json!({
                "format": "doc-canvas-review", "version": 1, "doc": path, "exportId": "word",
                "exportedAt": saved, "view": "original", "reviewer": by.name,
                "comments": [], "statusChanges": [],
            }));
        }
        if let Some(list) = reviews.last_mut().and_then(|review| review[what].as_array_mut()) {
            list.push(value);
        }
    };
    for (note, which) in file.notes.iter().zip(is_which) {
        let body = plain(&note.text);
        let thread = match which {
            Some(Known { thread, is_open, .. }) => {
                if note.is_done && is_open && note.parent.is_none() {
                    let change = json!({ "threadId": thread, "status": "resolved", "at": saved });
                    add(&note.by, "statusChanges", change);
                }
                Some(thread)
            }
            None if body.is_empty() => None,
            None => {
                let mut id = format!(
                    "c_{}",
                    hash(&format!("{}\n{}\n{body}", note.by.name, note.by.date), 16)
                );
                while made.contains(&id) {
                    id = format!("c_{}", hash(&id, 16));
                }
                made.push(id.clone());
                // Word has one level of answers.
                let parent = note.parent.and_then(|parent| ids.get(parent)?.clone());
                let thread = parent.clone().unwrap_or_else(|| id.clone());
                let date = if note.by.date.is_empty() { saved } else { &note.by.date };
                let body: String = note.text.chars().take(MOST / 2).collect();
                let mut comment =
                    json!({ "id": id, "threadId": thread, "body": body, "createdAt": date });
                if parent.is_none() {
                    let anchor =
                        place(doc, file, note).and_then(|range| anchor_of(doc, range).ok());
                    let anchor = anchor
                        .filter(|anchor| !anchor.quote.is_empty() && anchor.quote.len() < MOST);
                    comment["anchor"] = json!(anchor.unwrap_or_else(|| lost(file, note)));
                }
                add(&note.by, "comments", comment);
                if note.is_done && parent.is_none() {
                    add(
                        &note.by,
                        "statusChanges",
                        json!({ "threadId": thread, "status": "resolved", "at": saved }),
                    );
                }
                Some(thread)
            }
        };
        ids.push(thread);
    }
    reviews
}

/// For a comment on text that the document does not have.
fn lost(file: &Returned, note: &Note) -> Anchor {
    let words = note.place.and_then(|(start, end)| {
        let chars = &file.paras.get(start.0)?.chars;
        let to = if end.0 == start.0 { end.1 } else { chars.len() };
        let words: String =
            chars.get(start.1..to)?.iter().map(|char| char.char).take(200).collect();
        Some(words).filter(|words| !words.trim().is_empty())
    });
    Anchor {
        quote: words.unwrap_or_else(|| "a place in the Word copy".into()),
        ..Anchor::default()
    }
}
