//! Facts that know their source: which words of a document state something, and where that is from. They
//! are in `facts.json` in the folder beside the document, so the text and every export are without them.
//!
//! A fact is found by its words. When those change it is no longer the fact that was checked, and it goes.

use crate::docs::Docs;
use crate::words::{cut, squeeze};
use crate::workspace::read;
use canvas_engine::docs::write_atomic;
use doc_live::{Anchor, Live, TextIndex, find_anchor, origin, to_original};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

const FILE: &str = "facts.json";
/// How often to look whether a source changed.
pub const LOOK: Duration = Duration::from_secs(3);
/// A larger file is not read for its words.
const MOST: u64 = 20_000_000;
/// How much of a source is kept, to know when it changes.
const WORDS: usize = 400;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Fact {
    pub id: String,
    #[serde(flatten)]
    pub anchor: Anchor,
    /// None for one whose source is not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Source {
    /// A file in the repository, perhaps with a line or two (`data/visits.csv:4-6`), a web address, the id of
    /// a comment, or in a few words who said it.
    pub at: String,
    /// What it says there.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub words: String,
    /// For a file that is not text: its contents, to know when they change.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub hash: String,
}

/// What is known of a source now.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// No source is known.
    None,
    /// It still says so.
    Holds,
    /// It does not say so any more, or is gone.
    Changed,
    /// What cannot be looked up here: a web page, or what somebody said.
    Told,
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    facts: Vec<Fact>,
}

/// A file as it was when it was last looked at.
type Seen = Option<(SystemTime, u64)>;

pub struct Facts {
    docs: Arc<Docs>,
    /// For each open document, the files that its facts depend on.
    seen: Mutex<HashMap<String, Vec<(PathBuf, Seen)>>>,
}

fn seen(file: &PathBuf) -> Seen {
    let about = fs::metadata(file).ok()?;
    Some((about.modified().ok()?, about.len()))
}

/// The file and the lines in `data/visits.csv:4-6`.
fn split(at: &str) -> (&str, Option<(usize, usize)>) {
    let lines = at.rsplit_once(':').and_then(|(file, lines)| {
        let (first, last) = lines.split_once('-').unwrap_or((lines, lines));
        let (first, last) = (first.parse().ok()?, last.parse().ok()?);
        (0 < first && first <= last).then_some((file, (first, last)))
    });
    lines.map_or((at, None), |(file, lines)| (file, Some(lines)))
}

fn is_web(at: &str) -> bool {
    at.starts_with("https://") || at.starts_with("http://")
}

impl Facts {
    pub fn new(docs: Arc<Docs>) -> Self {
        Self { docs, seen: Mutex::default() }
    }

    fn file(&self, path: &str) -> PathBuf {
        self.docs.workspace.side_folder(path).join(FILE)
    }

    /// The facts of a document. Nothing is lost of a file that cannot be read: it is an error.
    pub fn read(&self, path: &str) -> anyhow::Result<Vec<Fact>> {
        let Some(text) = read(&self.file(path))? else { return Ok(Vec::new()) };
        let stored: Stored = serde_json::from_str(&text).map_err(|error| {
            let file = self.docs.workspace.name(&self.file(path));
            anyhow::anyhow!("{file} cannot be read ({error}). Restore it from git, or delete it.")
        })?;
        Ok(stored.facts)
    }

    fn write(&self, path: &str, facts: Vec<Fact>) -> anyhow::Result<()> {
        let file = self.file(path);
        if facts.is_empty() {
            return match fs::remove_file(&file) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
                _ => Ok(()),
            };
        }
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        let text = serde_json::to_string_pretty(&Stored { schema: 1, facts })?;
        Ok(write_atomic(&file, (text + "\n").as_bytes())?)
    }

    /// Change the facts of an open document, and show the page. Those whose words are gone go too.
    pub fn change(
        &self,
        path: &str,
        live: &Live,
        change: impl FnOnce(&mut Vec<Fact>) -> anyhow::Result<()>,
    ) -> anyhow::Result<()> {
        // One change at a time, also of two requests at once.
        let mut kept = self.seen.lock().unwrap();
        let mut facts = self.read(path)?;
        change(&mut facts)?;
        let text = original_text(live)?;
        let mut placed: Vec<_> = facts
            .into_iter()
            .filter_map(|fact| Some((find_anchor(&text, &fact.anchor)?, fact)))
            .collect();
        placed.sort_by_key(|(place, _)| *place);
        // Of two about the same words, the one that was given last holds.
        let mut facts: Vec<Fact> = Vec::new();
        for (at, (place, fact)) in placed.iter().enumerate() {
            if placed.get(at + 1).is_none_or(|(next, _)| next != place) {
                facts.push(fact.clone());
            }
        }
        self.write(path, facts.clone())?;
        self.show(path, live, &facts, &mut kept);
        Ok(())
    }

    /// A source as somebody gives it. `Err` says what is missing, for whoever gave it.
    pub fn source(&self, path: &str, at: &str, words: &str) -> Result<Source, String> {
        Ok(self.source_in_full(path, at, words)?.0)
    }

    /// The source, and its words in full, of which it keeps only the start when they are long.
    pub fn source_in_full(
        &self,
        path: &str,
        at: &str,
        words: &str,
    ) -> Result<(Source, String), String> {
        let source = |words: &str| {
            let said = squeeze(words);
            (Source { at: at.into(), words: cut(&said, WORDS), hash: String::new() }, said)
        };
        if is_web(at) {
            return Ok(source(words));
        }
        if let Some(said) = self.comment(path, at) {
            return Ok(source(if words.is_empty() { &said } else { words }));
        }
        let (file, lines) = split(at);
        let Some(bytes) = self.bytes(file) else {
            // Something with a dot or a slash and no space is meant as a file.
            let is_file = lines.is_some()
                || (!file.contains(' ') && (file.contains('/') || file.contains('.')));
            if is_file {
                return Err(format!("There is no file {file} in the repository."));
            }
            return Ok(source(words));
        };
        let Ok(text) = std::str::from_utf8(&bytes) else {
            let (source, said) = source(words);
            return Ok((Source { hash: hash(&bytes), ..source }, said));
        };
        if !words.is_empty() {
            if !squeeze(text).contains(&squeeze(words)) {
                return Err(format!("{file} does not say \"{}\".", cut(words, 80)));
            }
            return Ok(source(words));
        }
        let Some((first, last)) = lines else {
            return Err(format!("Say where in {file}: a line, as in {file}:12, or its words."));
        };
        let said: Vec<_> = text.lines().skip(first - 1).take(last - first + 1).collect();
        if said.concat().trim().is_empty() {
            return Err(format!("There is nothing on line {first} of {file}."));
        }
        Ok(source(&said.join("\n")))
    }

    /// A source as it is now, for a fact that a person says still holds.
    pub fn as_it_is(&self, path: &str, at: &str) -> Result<Source, String> {
        let (file, lines) = split(at);
        match self.bytes(file).filter(|_| lines.is_none()) {
            // Without a line, what counts is that nothing in the file changes from here on.
            Some(bytes) => Ok(Source { at: at.into(), words: String::new(), hash: hash(&bytes) }),
            None => self.source(path, at, ""),
        }
    }

    /// The contents of a file in the repository.
    fn bytes(&self, path: &str) -> Option<Vec<u8>> {
        let file = self.docs.workspace.servable(path).ok()??;
        let is_small = fs::metadata(&file).is_ok_and(|about| about.len() <= MOST);
        is_small.then(|| fs::read(&file).ok())?
    }

    /// What was said in a comment, when `at` is the id of one.
    fn comment(&self, path: &str, at: &str) -> Option<String> {
        let threads = self.docs.threads(path);
        let mut comments = threads.iter().flat_map(|thread| &thread.comments);
        let thread = threads.iter().find(|thread| thread.id == at);
        let first = thread.and_then(|thread| thread.comments.first());
        Some(first.or_else(|| comments.find(|comment| comment.id == at))?.body.clone())
    }

    pub fn state(&self, path: &str, source: Option<&Source>) -> State {
        let Some(Source { at, words, hash: known }) = source else { return State::None };
        if is_web(at) {
            return State::Told;
        }
        let state_of = |text: &str| match says(&squeeze(text), words) {
            true => State::Holds,
            false => State::Changed,
        };
        if at.starts_with("c_") {
            // One that was deleted cannot be looked up, and what it said is kept.
            return self.comment(path, at).map_or(State::Told, |said| state_of(&said));
        }
        let (file, lines) = split(at);
        let was_file = !known.is_empty() || !words.is_empty() && file.contains(['.', '/']);
        match self.bytes(file) {
            Some(bytes) if !known.is_empty() => {
                if hash(&bytes) == *known {
                    State::Holds
                } else {
                    State::Changed
                }
            }
            Some(bytes) => state_of(&String::from_utf8_lossy(&bytes)),
            None if lines.is_some() || was_file && !file.contains(' ') => State::Changed,
            None => State::Told,
        }
    }

    /// The facts as the page shows them.
    fn show(
        &self,
        path: &str,
        live: &Live,
        facts: &[Fact],
        kept: &mut HashMap<String, Vec<(PathBuf, Seen)>>,
    ) {
        let shown: Vec<Value> = facts
            .iter()
            .map(|fact| {
                let mut shown = json!(fact);
                shown["state"] = json!(self.state(path, fact.source.as_ref()));
                shown
            })
            .collect();
        let shown = Value::from(shown);
        let before = live.meta("facts");
        if before != shown && !(before.is_null() && facts.is_empty()) {
            live.set_meta("facts", &shown, origin::UNSAVED);
        }
        let root = self.docs.workspace.root();
        let sources = facts.iter().filter_map(|fact| fact.source.as_ref());
        let files = sources.filter(|source| !is_web(&source.at)).map(|source| {
            let (file, _) = split(&source.at);
            root.join(file)
        });
        let files = files.chain([self.file(path)]).map(|file| (file.clone(), seen(&file)));
        kept.insert(path.into(), files.collect());
    }

    /// Look at the sources of every open document again, where a file changed.
    pub fn look(&self) {
        let open = self.docs.open_documents();
        let mut kept = self.seen.lock().unwrap();
        kept.retain(|path, _| open.iter().any(|(other, _)| other == path));
        for (path, live) in open {
            let is_same = kept
                .get(&path)
                .is_some_and(|files| files.iter().all(|(file, known)| seen(file) == *known));
            if !is_same && let Ok(facts) = self.read(&path) {
                self.show(&path, &live, &facts, &mut kept);
            }
        }
    }

    /// The facts whose words are in the document, each with what is known of its source.
    pub fn all(&self, path: &str, live: &Live) -> anyhow::Result<Vec<(Fact, State)>> {
        let facts = self.read(path)?;
        if facts.is_empty() {
            return Ok(Vec::new());
        }
        let text = original_text(live)?;
        let here = facts.into_iter().filter(|fact| find_anchor(&text, &fact.anchor).is_some());
        Ok(here
            .map(|fact| {
                let state = self.state(path, fact.source.as_ref());
                (fact, state)
            })
            .collect())
    }
}

/// The text that facts are about: the document without what is only suggested, so that a suggestion inside
/// the words of a fact does not lose it.
fn original_text(live: &Live) -> anyhow::Result<Vec<u16>> {
    Ok(TextIndex::new(&to_original(&live.node()?)?.doc).text)
}

/// Whether a text has these words, and not only as a part of longer ones: `May,120` is not in `May,1200`.
/// Long words were cut off, perhaps inside of one: what comes after them can be anything.
fn says(text: &str, words: &str) -> bool {
    let (words, is_cut) = match words.strip_suffix('…') {
        Some(start) if !text.contains(words) => (start, true),
        _ => (words, false),
    };
    let is_word = |letter: Option<char>| letter.is_some_and(char::is_alphanumeric);
    let is_digit = |letter: Option<char>| letter.is_some_and(|letter| letter.is_ascii_digit());
    let (first, last) = (words.chars().next(), words.chars().next_back());
    text.match_indices(words).any(|(at, _)| {
        let mut before = text[..at].chars().rev();
        let mut after = text[at + words.len()..].chars();
        let (before, after) = ([before.next(), before.next()], [after.next(), after.next()]);
        let goes_on = |[near, far]: [Option<char>; 2], end: Option<char>| {
            is_word(near) && is_word(end) || near == Some('.') && is_digit(far) && is_digit(end)
        };
        !goes_on(before, first) && (is_cut || !goes_on(after, last))
    })
}

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}

/// The figures in some words that the words of a source do not have, such as one that was worked out.
pub fn figures_missing(words: &str, source: &str) -> Vec<String> {
    let figures = |text: &str| -> Vec<String> {
        let is_part = |letter: char| letter.is_ascii_digit() || matches!(letter, '.' | ',');
        let parts = text.split(|letter| !is_part(letter));
        parts.map(|part| part.trim_matches(['.', ',']).into()).collect()
    };
    // A comma in a source is in a number, or between two of a table.
    let known = figures(source);
    let known: Vec<_> = known
        .iter()
        .flat_map(|part| part.split(',').map(String::from).chain([part.replace(',', "")]))
        .collect();
    let mut missing: Vec<_> = figures(words).iter().map(|part| part.replace(',', "")).collect();
    missing.retain(|figure| !figure.is_empty() && !known.contains(figure));
    missing
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_source_is_a_file_with_lines_or_words() {
        assert_eq!(split("a/b.csv:4-6"), ("a/b.csv", Some((4, 6))));
        assert_eq!(split("a/b.csv:4"), ("a/b.csv", Some((4, 4))));
        assert_eq!(split("a/b.csv"), ("a/b.csv", None));
        assert_eq!(split("Dana: 6-4"), ("Dana: 6-4", None));
    }

    #[test]
    fn words_are_found_whole() {
        assert!(says("April,95 May,120 June,7", "May,120"));
        assert!(says("It was 120.", "120") && says("2026,120", "120"));
        assert!(!says("May,1200", "May,120") && !says("May,120.5", "May,120"));
        assert!(!says("3.120", "120") && !says("Dismay,120", "may,120"));
        assert!(says("May,1200 May,120", "May,120"));
        // The end was cut off.
        assert!(says("The brook was given back", "The brook was gi…"));
        assert!(!says("The brook was taken", "The brook was gi…") && says("Wait… now", "Wait…"));
    }

    #[test]
    fn figures_are_compared_as_numbers() {
        assert!(figures_missing("1,500 visits in 2026", "2026,1500").is_empty());
        assert_eq!(figures_missing("up 12.5%.", "8 and 9"), ["12.5"]);
    }
}
