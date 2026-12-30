//! An open document: what its writers share, and its files. The file on disk is the truth, and the
//! shared document is how those who write at the same time come together. Its layout is that of
//! `Y_KEYS` in `packages/core`, because the page reads it too.

use crate::anchor::Anchor;
use crate::passages::changed_blocks;
use crate::sidecar::{AuthorKind, Comment, Suggestion, SuggestionFile, Thread, needs_claude};
use crate::threads::{assemble_threads, comment_files, thread_id};
use crate::tracking::suggestion_of;
use crate::{
    Error, Part, Tree, any, assign_block_ids, comment_anchors, extract_suggestions,
    merge_from_disk, new_id, parse_conflicts, places, restore, suggestion_ranges,
};
use canvas_engine::docs::{remove_file, write_atomic};
use doc_markdown::{Preserver, Suggestions, parse, serialize};
use doc_model::{Fragment, Node, Transform};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::{fs, io};
use yrs::types::EntryChange;
use yrs::undo::UndoManager;
use yrs::{
    ClientID, Doc, ID, Map, MapRef, Observable, Origin, Out, ReadTxn, StickyIndex, Transact,
    TransactionMut, XmlFragmentRef,
};

/// Who makes a change, as the origin of its transaction.
pub mod origin {
    /// Claude's edits, which alone can be undone as such.
    pub const TOOL: &str = "doc-canvas:tool";
    /// What Claude changes besides the text.
    pub const CLAUDE_META: &str = "doc-canvas:claude-meta";
    /// The person, from the page.
    pub const PERSON: &str = "doc-canvas:person";
    /// A change that was made to the files. It can need a save: what both sides changed becomes a
    /// suggestion, which has a file.
    pub const FILES: &str = "doc-canvas:disk";
    /// What is not in any file, so that nothing has to be saved. The engine knows this one.
    pub const UNSAVED: &str = "disk";
}

/// Why a document could not be read, changed or saved.
#[derive(Debug)]
pub enum Fault {
    Document(Error),
    File(io::Error),
}

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::Document(error) => error.fmt(f),
            Self::File(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for Fault {}

impl From<Error> for Fault {
    fn from(error: Error) -> Self {
        Self::Document(error)
    }
}

impl From<doc_model::Error> for Fault {
    fn from(error: doc_model::Error) -> Self {
        Self::Document(error.into())
    }
}

impl From<doc_markdown::TooDeep> for Fault {
    fn from(error: doc_markdown::TooDeep) -> Self {
        Self::Document(error.into())
    }
}

impl From<io::Error> for Fault {
    fn from(error: io::Error) -> Self {
        Self::File(error)
    }
}

pub type Result<T> = std::result::Result<T, Fault>;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ReviewState {
    #[default]
    Draft,
    InReview,
    Approved,
}

impl ReviewState {
    pub fn name(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::InReview => "in-review",
            Self::Approved => "approved",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        [Self::Draft, Self::InReview, Self::Approved].into_iter().find(|state| state.name() == name)
    }

    /// As people write it in frontmatter, such as `In review`.
    fn from_words(words: &str) -> Option<Self> {
        let words: Vec<_> = words.split_whitespace().collect();
        Self::from_name(&words.join("-").to_lowercase())
    }
}

/// What is on disk, as far as this process knows.
#[derive(Default)]
struct Files {
    /// The Markdown as it was last read or written, which every merge starts from. `None` when there
    /// is no such file yet, or when it had git conflicts from the start.
    base: Option<String>,
    /// The file went away outside the canvas: its next save writes it whatever it holds.
    is_lost: bool,
    /// The side files as they were last read or written.
    side: BTreeMap<PathBuf, Value>,
    /// Those who review, and the decisions; `None` when the document has always been a draft.
    review: Option<Review>,
    /// The review state that the `status` of the frontmatter goes with.
    status: ReviewState,
    /// Remembers what it wrote.
    preserver: Preserver,
}

#[derive(Clone, Default)]
struct Review {
    reviewers: Vec<Value>,
    /// The oldest first.
    decisions: Vec<Value>,
}

/// A change of the document.
#[derive(Clone, Copy)]
pub struct Edit<'a> {
    pub origin: &'static str,
    /// The suggestion that it makes.
    pub suggestion: Option<&'a Suggestion>,
    /// The comment thread that it adds or changes.
    pub thread: Option<&'a Value>,
    /// Which Claude makes it, when there are several. Nothing for the one that the person talks with.
    pub writer: &'a str,
    /// The changes with one name are undone together, also when others were made between them.
    pub run: Option<&'a str>,
}

impl Edit<'_> {
    pub fn new(origin: &'static str) -> Self {
        Self { origin, suggestion: None, thread: None, writer: "", run: None }
    }
}

/// One change of Claude, to take back.
#[derive(Clone, Default)]
struct Step {
    /// The suggestion that it made.
    made: Option<String>,
    writer: String,
    run: Option<String>,
    /// The blocks at the top that it changed.
    blocks: HashSet<String>,
}

/// Why a change is not taken back: another Claude has changed something in the same blocks since.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shared;

/// What Claude did, to take back.
struct Steps {
    manager: UndoManager<()>,
    /// What there is to know of each step in it.
    steps: Vec<Step>,
    /// The steps that were taken back, with the suggestions that they had made.
    undone: Vec<(Step, Option<Value>)>,
    /// The suggestions among them that the person has decided on.
    settled: HashSet<String>,
}

impl Steps {
    /// Whether a step is still Claude's to take back.
    fn is_open(&self, step: &Step) -> bool {
        step.made.as_ref().is_none_or(|id| !self.settled.contains(id))
    }

    /// How many there are to take back, of those that count.
    fn count(&self, counts: impl Fn(&str) -> bool) -> usize {
        let mut runs = HashSet::new();
        let open = self.steps.iter().filter(|step| self.is_open(step) && counts(&step.writer));
        open.filter(|step| step.run.as_ref().is_none_or(|run| runs.insert(run))).count()
    }
}

pub struct Live {
    pub doc: Doc,
    root: XmlFragmentRef,
    meta: MapRef,
    threads: MapRef,
    suggestions: MapRef,
    /// Of text that someone deleted and brought back: the first old id, as `client:clock`, to how many
    /// follow on it, and the first new id.
    copies: MapRef,
    path: PathBuf,
    folder: PathBuf,
    /// Always locked before a transaction starts, never in one.
    files: Mutex<Files>,
    /// Always locked before a transaction starts, never in one.
    undo: Mutex<Steps>,
    /// The texts that Claude left, as hashes, since the document was empty and while everything in it is
    /// Claude's. After an undo it has an earlier one of them again.
    draft: Mutex<HashSet<[u8; 32]>>,
    /// The comments that were there before Claude began, such as the request for the draft.
    asked: Mutex<HashSet<String>>,
}

/// Whether a document has no words and nothing else to see.
pub fn is_empty(content: &Fragment) -> bool {
    content.nodes().iter().all(|node| {
        let has_something = node.is_text() || (node.is_leaf() && node.name() != "hardBreak");
        !has_something && is_empty(node.content())
    })
}

/// A hash of a document as a reader sees it, without comments and the ids of its blocks.
fn as_read(node: &Node) -> [u8; 32] {
    Sha256::digest(serialize(&node.to_json().content, None, Suggestions::Accepted)).into()
}

impl Live {
    /// Read a file and its side files, which are in `folder`, into a fresh shared document. When there
    /// is no file, the document is empty.
    pub fn open(doc: &Doc, path: &Path, folder: &Path) -> Result<Self> {
        let live = Self {
            root: doc.get_or_insert_xml_fragment("default"),
            meta: doc.get_or_insert_map("meta"),
            threads: doc.get_or_insert_map("threads"),
            suggestions: doc.get_or_insert_map("suggestions"),
            copies: doc.get_or_insert_map("copies"),
            path: path.into(),
            folder: folder.into(),
            files: Mutex::default(),
            undo: Mutex::new(Steps {
                manager: claude_undo(),
                steps: Vec::new(),
                undone: Vec::new(),
                settled: HashSet::new(),
            }),
            draft: Mutex::default(),
            asked: Mutex::default(),
            doc: doc.clone(),
        };
        live.load()?;
        live.undo().manager.expand_scope(doc, &live.root);
        Ok(live)
    }

    fn load(&self) -> Result<()> {
        let on_disk = read_text(&self.path)?;
        let text = on_disk.as_deref().unwrap_or_default();
        let conflict = has_conflicts(text).then_some(text);
        let parsed = parse(if conflict.is_some() { "" } else { text })?;
        let comments = read_all(&self.comments())?;
        let suggestions = read_all(&self.folder.join("suggestions"))?;
        let read = suggestions.iter().filter_map(|file| {
            let read = SuggestionFile::deserialize(file);
            read.ok().filter(|read: &SuggestionFile| is_file_name(&read.suggestion.id))
        });
        let read: Vec<_> = read.collect();
        let threads = assemble_threads(&comments);
        let restored = restore_threads(&Node::from_json(&parsed.doc)?, &read, &threads)?;
        let mut tr = Transform::new(restored.doc);
        assign_block_ids(&mut tr)?;

        let mut files = self.files();
        let review_path = self.review_path();
        let review = read_json(&review_path)?;
        let state = |review: &Value| review["state"].as_str().and_then(ReviewState::from_name);
        files.status = match &review {
            Some(review) => state(review),
            None => parsed.frontmatter.as_deref().and_then(status_of),
        }
        .unwrap_or_default();
        if let Some(review) = review {
            let list = |name: &str| review[name].as_array().cloned().unwrap_or_default();
            files.review =
                Some(Review { reviewers: list("reviewers"), decisions: list("decisions") });
            files.side.insert(review_path, review);
        }

        {
            let mut txn = self.doc.transact_mut_with(origin::UNSAVED);
            Tree::write(&mut txn, &self.root, &tr.doc);
            let decisions = files.review.clone().unwrap_or_default().decisions;
            set(&self.meta, &mut txn, "frontmatter", &json!(parsed.frontmatter));
            set(&self.meta, &mut txn, "claudeMode", &json!("auto"));
            set(&self.meta, &mut txn, "reviewState", &json!(files.status.name()));
            set(&self.meta, &mut txn, "decisions", &json!(decisions));
            self.set_conflict(&mut txn, conflict);
            for (id, thread) in &threads {
                set(&self.threads, &mut txn, id, thread);
            }
            for SuggestionFile { suggestion, .. } in &read {
                if !restored.lost_suggestions.contains(&suggestion.id) {
                    set(&self.suggestions, &mut txn, &suggestion.id, &json!(suggestion));
                }
            }
        }

        files.base = on_disk.filter(|text| !has_conflicts(text));
        // Replies to a thread that is not there are left alone.
        let known: HashSet<_> = threads.iter().map(|(id, _)| id.as_str()).collect();
        for file in comments.iter().filter(|file| known.contains(thread_id(file))) {
            files.side.insert(self.comment_path(id_of(file)), file.clone());
        }
        for file in &read {
            // As it would be written, so that a file that lacks something is written again.
            files.side.insert(self.suggestion_path(&file.suggestion.id), json!(file));
        }
        Ok(())
    }

    fn files(&self) -> MutexGuard<'_, Files> {
        self.files.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn undo(&self) -> MutexGuard<'_, Steps> {
        self.undo.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// The files and folders whose changes on disk matter here.
    pub fn watched(&self) -> Vec<PathBuf> {
        vec![self.path.clone(), self.comments()]
    }

    fn comments(&self) -> PathBuf {
        self.folder.join("comments")
    }

    fn comment_path(&self, id: &str) -> PathBuf {
        self.comments().join(format!("{id}.json"))
    }

    fn suggestion_path(&self, id: &str) -> PathBuf {
        self.folder.join("suggestions").join(format!("{id}.json"))
    }

    fn review_path(&self) -> PathBuf {
        self.folder.join("review.json")
    }

    /// The document as it is now.
    pub fn node(&self) -> Result<Node> {
        let tree = Tree::read(&self.doc.transact(), &self.root)?;
        if tree.is_broken {
            Tree::repair(&mut self.doc.transact_mut_with(origin::UNSAVED), &self.root);
        }
        Ok(tree.doc)
    }

    /// The document as Markdown. Blocks that nobody changed keep their text in the file.
    pub fn markdown(&self, suggestions: Suggestions) -> Result<String> {
        let mut files = self.files();
        let node = self.node()?;
        Ok(self.write_markdown(&mut files, &node, suggestions))
    }

    /// A part of the document as the page shows it, for presence: it stays with its text.
    pub fn cursor(&self, from: usize, to: usize) -> Option<Value> {
        self.cursor_in(&self.doc.transact(), from, to)
    }

    /// The same for a part that is looked for in the document as it is now. Nobody else can write between
    /// the two, which would move the part.
    pub fn cursor_of(&self, find: impl FnOnce(&Node) -> Option<(usize, usize)>) -> Option<Value> {
        let txn = self.doc.transact();
        let (from, to) = find(&Tree::read(&txn, &self.root).ok()?.doc)?;
        self.cursor_in(&txn, from, to)
    }

    fn cursor_in(&self, txn: &impl ReadTxn, from: usize, to: usize) -> Option<Value> {
        let [anchor, head] =
            [from, to].map(|at| places::place(txn, self.doc.offset_kind(), &self.root, at));
        Some(json!({ "anchor": anchor?, "head": head? }))
    }

    /// Where a part that a page shows is now. The first position is not after the second one.
    pub fn selection(&self, cursor: &Value) -> Option<(usize, usize)> {
        let txn = self.doc.transact();
        let position = |name: &str| {
            let place = StickyIndex::deserialize(&cursor[name]).ok()?;
            places::position(&txn, self.doc.offset_kind(), &self.root, &place)
        };
        let (anchor, head) = (position("anchor")?, position("head")?);
        Some((anchor.min(head), anchor.max(head)))
    }

    fn write_markdown(&self, files: &mut Files, node: &Node, suggestions: Suggestions) -> String {
        let content = node.to_json().content;
        let frontmatter = self.frontmatter();
        let Files { base, preserver, .. } = files;
        preserver.write(base.as_deref(), &content, frontmatter.as_deref(), suggestions)
    }

    /// A value that is about the document as a whole.
    pub fn meta(&self, name: &str) -> Value {
        get(&self.meta, &self.doc.transact(), name)
    }

    pub fn set_meta(&self, name: &str, value: &Value, origin: &'static str) {
        set(&self.meta, &mut self.doc.transact_mut_with(origin), name, value);
    }

    pub fn frontmatter(&self) -> Option<String> {
        self.meta("frontmatter").as_str().map(Into::into)
    }

    pub fn review_state(&self) -> ReviewState {
        self.meta("reviewState").as_str().and_then(ReviewState::from_name).unwrap_or_default()
    }

    /// Whether the file was moved or deleted outside the canvas. Nothing is saved until it is back, or
    /// until the person keeps it.
    pub fn is_gone(&self) -> bool {
        self.meta("gone") == true
    }

    /// The file is there again after it was gone.
    fn found_again(&self, files: &mut Files) {
        if files.is_lost {
            files.is_lost = false;
            self.meta.remove(&mut self.doc.transact_mut_with(origin::UNSAVED), "gone");
        }
    }

    /// Whether another program saved the file as other than UTF-8 while it was open. Its letters would
    /// be lost in a merge, so nothing is read from it or written to it then.
    pub fn is_not_utf8(&self) -> bool {
        self.meta("notUtf8") == true
    }

    /// Whether the file has git conflicts. Nothing is saved while it has.
    pub fn has_conflict(&self) -> bool {
        self.meta("conflict") == true
    }

    /// Every comment thread, the oldest first.
    pub fn threads(&self) -> Vec<Value> {
        let mut threads: Vec<_> = values(&self.threads, &self.doc.transact());
        threads.sort_by_cached_key(|(id, thread)| {
            (thread["comments"][0]["createdAt"].as_str().unwrap_or_default().to_owned(), id.clone())
        });
        threads.into_iter().map(|(_, thread)| thread).collect()
    }

    pub fn set_thread(&self, id: &str, thread: &Value, origin: &'static str) {
        set(&self.threads, &mut self.doc.transact_mut_with(origin), id, thread);
    }

    pub fn thread(&self, id: &str) -> Option<Value> {
        Some(get(&self.threads, &self.doc.transact(), id)).filter(|thread| !thread.is_null())
    }

    /// Change a thread that is there, so that nothing is lost that others change in it. Gives whether
    /// it was.
    pub fn change_thread(
        &self,
        id: &str,
        origin: &'static str,
        change: impl FnOnce(&mut Value),
    ) -> bool {
        let mut txn = self.doc.transact_mut_with(origin);
        let mut thread = get(&self.threads, &txn, id);
        if thread.is_null() {
            return false;
        }
        change(&mut thread);
        set(&self.threads, &mut txn, id, &thread);
        true
    }

    /// Call `found` with the id of each comment that someone writes for Claude, or sends to it.
    /// `is_person` tells from the origin of a change whether a person made it in a page.
    pub fn on_request(
        &self,
        is_person: fn(&[u8]) -> bool,
        found: impl Fn(String) + Send + Sync + 'static,
    ) {
        let last = |value: &Out| -> Option<(Thread, Comment)> {
            let Out::Any(value) = value else { return None };
            let thread = Thread::deserialize(any::to_json(value)?).ok()?;
            let last = thread.comments.last()?.clone();
            Some((thread, last))
        };
        self.threads.observe("requests", move |txn, event| {
            if !txn.origin().is_some_and(|origin| is_person(origin.as_ref())) {
                return;
            }
            for change in event.keys(txn).values() {
                let (before, now) = match change {
                    EntryChange::Inserted(now) => (None, now),
                    EntryChange::Updated(before, now) => (last(before), now),
                    EntryChange::Removed(_) => continue,
                };
                let Some((_, asked)) = last(now).filter(|(thread, _)| needs_claude(thread)) else {
                    continue;
                };
                // A thread that is resolved or opened again asks nothing new.
                let is_same = before.is_some_and(|(before, _)| {
                    let mut comments = before.comments.iter();
                    comments.any(|comment| {
                        comment.id == asked.id
                            && comment.body == asked.body
                            && comment.to_claude == asked.to_claude
                    })
                });
                if !is_same {
                    found(asked.id);
                }
            }
        });
    }

    /// What is known of the suggestion with an id.
    pub fn suggestion(&self, id: &str) -> Option<Suggestion> {
        Suggestion::deserialize(get(&self.suggestions, &self.doc.transact(), id)).ok()
    }

    /// What is known of every open suggestion, the oldest first.
    pub fn suggestions(&self) -> Vec<Value> {
        let mut suggestions: Vec<_> = values(&self.suggestions, &self.doc.transact());
        suggestions.sort_by_cached_key(|(id, suggestion)| {
            (suggestion["createdAt"].as_str().unwrap_or_default().to_owned(), id.clone())
        });
        suggestions.into_iter().map(|(_, suggestion)| suggestion).collect()
    }

    pub fn suggestion_count(&self) -> usize {
        self.suggestions.len(&self.doc.transact()) as usize
    }

    pub fn set_suggestion(&self, suggestion: &Suggestion, origin: &'static str) {
        let txn = &mut self.doc.transact_mut_with(origin);
        set(&self.suggestions, txn, &suggestion.id, &json!(suggestion));
    }

    /// Set the review state, and add a decision to the log when one is given.
    pub fn set_review_state(
        &self,
        state: ReviewState,
        decision: Option<(&str, &str)>,
        origin: &'static str,
    ) {
        let mut files = self.files();
        let mut txn = self.doc.transact_mut_with(origin);
        set(&self.meta, &mut txn, "reviewState", &json!(state.name()));
        if let Some((decision, by)) = decision {
            let review = files.review.get_or_insert_default();
            review
                .decisions
                .push(json!({ "date": crate::time::now(), "decision": decision, "by": by }));
            set(&self.meta, &mut txn, "decisions", &json!(review.decisions));
        }
        drop(txn);
        self.follow_status(&mut files);
    }

    /// Change the document as one step, see `edit_as`.
    pub fn edit<T>(
        &self,
        origin: &'static str,
        change: impl FnOnce(&mut Transform) -> crate::Result<T>,
    ) -> Result<T> {
        self.edit_as(Edit::new(origin), change)
    }

    /// Nothing is written yet but a title or the hints of a template, so what Claude makes of it is a draft
    /// of its own. What a person has said until now asks for that draft and is not about it.
    pub fn begin_draft(&self) -> Result<()> {
        self.draft().insert(as_read(&self.node()?));
        let threads = self.threads();
        let comments = threads.iter().filter_map(|thread| thread["comments"].as_array()).flatten();
        let ids = comments.filter_map(|comment| comment["id"].as_str().map(str::to_owned));
        *self.asked() = ids.collect();
        Ok(())
    }

    /// Whether Claude alone wrote what is in the document, since it was empty or [Live::begin_draft], and
    /// nobody has said anything about it. What somebody else changed and put back does not count.
    pub fn is_claudes_draft(&self) -> Result<bool> {
        let is_claudes = self.is_as_left(&self.node()?);
        let asked = self.asked();
        let by_person = |comment: &Value| {
            comment["author"]["kind"] == "person"
                && !comment["id"].as_str().is_some_and(|id| asked.contains(id))
        };
        let is_discussed = |thread: &Value| {
            thread["comments"].as_array().is_some_and(|comments| comments.iter().any(by_person))
        };
        Ok(is_claudes && !self.threads().iter().any(is_discussed))
    }

    /// A person changed something that belongs to the document and is not in its text, such as the words of a
    /// drawing: it is not Claude's own any more.
    pub fn end_draft(&self) {
        self.draft().clear();
    }

    fn draft(&self) -> MutexGuard<'_, HashSet<[u8; 32]>> {
        self.draft.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn asked(&self) -> MutexGuard<'_, HashSet<String>> {
        self.asked.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// Whether a document is empty or as Claude left it.
    fn is_as_left(&self, node: &Node) -> bool {
        is_empty(node.content()) || self.draft().contains(&as_read(node))
    }

    /// Change the document. Only what differs is written, so what others do elsewhere in it meanwhile
    /// is kept. When the change fails, nothing is written.
    pub fn edit_as<T>(
        &self,
        edit: Edit,
        change: impl FnOnce(&mut Transform) -> crate::Result<T>,
    ) -> Result<T> {
        // It also takes away what the schema does not have, which is no part of this change.
        self.node()?;
        let mut undo = self.undo();
        let last = undo.steps.last().and_then(|step| step.run.as_deref());
        if edit.run.is_none() || last != edit.run {
            undo.manager.reset();
        }
        let (result, blocks) = {
            let mut txn = self.doc.transact_mut_with(edit.origin);
            let mut tr = Transform::new(Tree::read(&txn, &self.root)?.doc);
            let before = tr.doc.clone();
            let result = change(&mut tr)?;
            let mut blocks = HashSet::new();
            if let Some(thread) = edit.thread {
                set(&self.threads, &mut txn, id_of(thread), thread);
            }
            if tr.doc != before {
                if edit.origin == origin::TOOL {
                    // What somebody else proposed, such as in Word, comes in through Claude too.
                    let is_own = |by: &Suggestion| by.author.kind == AuthorKind::Claude;
                    let is_claudes = self.is_as_left(&before) && edit.suggestion.is_none_or(is_own);
                    let mut draft = self.draft();
                    if is_claudes {
                        draft.insert(as_read(&tr.doc));
                    } else {
                        draft.clear();
                    }
                }
                if let Some(suggestion) = edit.suggestion {
                    set(&self.suggestions, &mut txn, &suggestion.id, &json!(suggestion));
                }
                assign_block_ids(&mut tr)?;
                blocks = changed_blocks(&before, &tr.doc);
                Tree::write(&mut txn, &self.root, &tr.doc);
            }
            (result, blocks)
        };
        let step = Step {
            made: edit.suggestion.map(|suggestion| suggestion.id.clone()),
            writer: edit.writer.into(),
            run: edit.run.map(Into::into),
            blocks: HashSet::new(),
        };
        let steps = undo.manager.undo_stack().len();
        undo.steps.resize(steps, step);
        if edit.origin == origin::TOOL
            && let Some(last) = undo.steps.last_mut()
        {
            last.blocks.extend(blocks);
        }
        self.count_undo(&undo);
        Ok(result)
    }

    /// Take back Claude's last change. Gives whether that did anything, or nothing when there was none.
    pub fn undo_claude(&self) -> Option<bool> {
        self.undo_claude_of(|_| true).ok().flatten()
    }

    /// Take back the last change of the Claudes that count.
    pub fn undo_claude_of(
        &self,
        counts: impl Fn(&str) -> bool,
    ) -> std::result::Result<Option<bool>, Shared> {
        if let Ok(node) = self.node() {
            self.note_settled(&node);
        }
        let mut undo = self.undo();
        let is_it = |step: &Step| undo.is_open(step) && counts(&step.writer);
        let Some(last) = undo.steps.iter().rposition(is_it) else { return Ok(None) };
        let run = undo.steps[last].run.clone();
        // What others did inside of it would go too.
        let is_of_run = |at: usize| at == last || run.is_some() && undo.steps[at].run == run;
        for at in (0..=last).filter(|at| is_of_run(*at)) {
            let mut later = undo.steps[at + 1..].iter().filter(|step| !counts(&step.writer));
            if later.any(|step| !step.blocks.is_disjoint(&undo.steps[at].blocks)) {
                return Err(Shared);
            }
        }
        let mut is_undone = self.undo_step(&mut undo, last);
        while let Some(run) = &run
            && let Some(more) = undo.steps.iter().rposition(|step| step.run.as_ref() == Some(run))
        {
            is_undone |= self.undo_step(&mut undo, more);
        }
        self.count_undo(&undo);
        Ok(Some(is_undone))
    }

    /// Which Claude made an open suggestion, since the document was opened.
    pub fn maker(&self, suggestion: &str) -> Option<String> {
        let undo = self.undo();
        let mut steps = undo.steps.iter().rev();
        let step = steps.find(|step| step.made.as_deref() == Some(suggestion))?;
        Some(step.writer.clone())
    }

    /// How many changes of the Claudes that count there are to take back.
    pub fn undo_count(&self, counts: impl Fn(&str) -> bool) -> usize {
        self.undo().count(counts)
    }

    fn undo_step(&self, undo: &mut Steps, last: usize) -> bool {
        let steps = undo.steps.clone();
        let is_open = |at: usize| steps.get(at).is_none_or(|step| undo.is_open(step));
        // The ones after it are of others, and stay.
        let open: Vec<bool> = (0..steps.len()).map(|at| at <= last && is_open(at)).collect();
        undo.manager.count_copies(&self.copies());
        // The old words are still there beside those of a suggestion.
        let is_undone = undo.manager.undo_open(
            |at| open[at],
            |at| steps[at].made.is_none(),
            "suggestionInsert",
            "comment",
        );
        let step = undo.steps.remove(last);
        let is_undone = is_undone == Some(true);
        if is_undone {
            let made = step.made.as_ref();
            let record = made.map(|id| get(&self.suggestions, &self.doc.transact(), id));
            // An earlier version of the same suggestion is back, with its own reason.
            if let (Some(id), Ok(node)) = (made, self.node())
                && let Some(back) = suggestion_ranges(&node).iter().find(|open| open.id == *id)
            {
                let back = suggestion_of(id, &back.attrs, &crate::time::now());
                set(
                    &self.suggestions,
                    &mut self.doc.transact_mut_with(origin::TOOL),
                    id,
                    &json!(back),
                );
            }
            undo.undone.push((step, record.filter(|record| !record.is_null())));
        }
        is_undone
    }

    /// What the pages told of the text that came back in them, see `UndoManager::count_copies`.
    fn copies(&self) -> Vec<(ID, u32, ID)> {
        let read = |(from, copy): (String, Value)| {
            let (client, clock) = from.split_once(':')?;
            let number = |at: usize| copy[at].as_f64().map(|number| number as u64);
            let old = ID::new(ClientID::new(client.parse().ok()?), clock.parse().ok()?);
            let new = ID::new(ClientID::new(number(1)?), u32::try_from(number(2)?).ok()?);
            Some((old, u32::try_from(number(0)?).ok()?, new))
        };
        values(&self.copies, &self.doc.transact()).into_iter().filter_map(read).collect()
    }

    /// Bring back what [Live::undo_claude] took last. Gives whether there was something.
    pub fn redo_claude(&self) -> bool {
        let mut undo = self.undo();
        let mut is_redone = self.redo_step(&mut undo);
        // The others of its run were taken back right after it.
        while let Some((next, _)) = undo.undone.last()
            && next.run.is_some()
            && undo.steps.last().is_some_and(|step| step.run == next.run)
        {
            is_redone |= self.redo_step(&mut undo);
        }
        self.count_undo(&undo);
        is_redone
    }

    fn redo_step(&self, undo: &mut Steps) -> bool {
        // A new change of Claude's empties the stack.
        let kept = undo.manager.redo_stack().len();
        let stale = undo.undone.len().saturating_sub(kept);
        undo.undone.drain(..stale);
        if kept == 0 {
            return false;
        }
        let (step, made) = undo.undone.pop().unwrap_or_default();
        let id = made.as_ref().map(|made| id_of(made).to_owned());
        // Before its words are back, so that the page never shows them without their reason.
        if let (Some(id), Some(made)) = (&id, &made) {
            set(&self.suggestions, &mut self.doc.transact_mut_with(origin::TOOL), id, made);
        }
        let is_redone = undo.manager.redo_last(made.is_none(), "comment");
        let steps = undo.manager.undo_stack().len();
        undo.steps.resize(steps, Step { made: id, ..step });
        is_redone
    }

    /// A suggestion that the person accepted or rejected is not Claude's to take back: its words are part
    /// of the person's text now, or gone. Its step counts again once the person undoes that decision.
    fn note_settled(&self, node: &Node) {
        let open = suggestion_ranges(node);
        let mut undo = self.undo();
        let is_settled = |id: &&String| !open.iter().any(|range| range.id == **id);
        let settled = undo
            .steps
            .iter()
            .filter_map(|step| step.made.as_ref())
            .filter(is_settled)
            .cloned()
            .collect();
        undo.settled = settled;
        self.count_undo(&undo);
    }

    /// The page shows a button while there is something of Claude's to undo.
    fn count_undo(&self, undo: &Steps) {
        let mut txn = self.doc.transact_mut_with(origin::UNSAVED);
        let count = json!(undo.count(|_| true));
        let shown = get(&self.meta, &txn, "claudeUndo");
        if shown != count && !(shown.is_null() && count == 0) {
            set(&self.meta, &mut txn, "claudeUndo", &count);
        }
    }

    /// Bring in what changed in the files.
    pub fn merge_from_disk(&self) -> Result<()> {
        self.merge_file()?;
        self.merge_comments()
    }

    fn merge_file(&self) -> Result<()> {
        let mut files = self.files();
        let text = match fs::read_to_string(&self.path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => {
                self.set_meta("notUtf8", &json!(true), origin::UNSAVED);
                self.found_again(&mut files);
                return Ok(());
            }
            text => Some(text?),
        };
        let Some(text) = text else {
            // Writing it again would undo that, or leave a second copy of a file that was renamed, so
            // nothing is saved until the person says so in the page, which takes `gone` away. One that is
            // converted can be gone for a moment: it still counts as not UTF-8 then.
            if files.base.is_some() && !files.is_lost && !self.is_not_utf8() {
                files.is_lost = true;
                self.set_meta("gone", &json!(true), origin::UNSAVED);
            }
            return Ok(());
        };
        self.found_again(&mut files);
        if self.is_not_utf8() {
            // Saves what was written here meanwhile, too.
            self.meta.remove(&mut self.doc.transact_mut_with(origin::FILES), "notUtf8");
        }
        let had_conflict = self.has_conflict();
        if files.base.as_deref() == Some(&*text) && !had_conflict {
            return Ok(());
        }
        if has_conflicts(&text) {
            self.set_conflict(&mut self.doc.transact_mut_with(origin::UNSAVED), Some(&text));
            return Ok(());
        }
        self.node()?;
        let now = crate::time::now();
        let mut txn = self.doc.transact_mut_with(origin::FILES);
        let node = Tree::read(&txn, &self.root)?.doc;
        let frontmatter = get(&self.meta, &txn, "frontmatter");
        // While there was a conflict, the base stayed what it was before that, so that what was
        // written meanwhile is merged too.
        let base = files.base.as_deref().unwrap_or_default();
        let merged =
            merge_from_disk(&node, frontmatter.as_str(), base, &text, &now, || new_id('s'))?;
        let mut tr = Transform::new(merged.doc);
        assign_block_ids(&mut tr)?;
        Tree::write(&mut txn, &self.root, &tr.doc);
        set(&self.meta, &mut txn, "frontmatter", &json!(merged.frontmatter));
        if had_conflict {
            self.set_conflict(&mut txn, None);
        }
        for suggestion in &merged.conflicts {
            set(&self.suggestions, &mut txn, &suggestion.id, &json!(suggestion));
        }
        files.base = Some(text);
        Ok(())
    }

    /// Comments that came, changed or went without us, such as with a git pull. Those made here that
    /// have no file yet stay.
    fn merge_comments(&self) -> Result<()> {
        let mut files = self.files();
        let comments = read_all(&self.comments())?;
        let path = |file: &Value| self.comment_path(id_of(file));
        let on_disk: HashSet<_> = comments.iter().map(path).collect();
        let was_saved = |path: &PathBuf| files.side.contains_key(path);
        let is_new = |file: &&Value| files.side.get(&path(file)) != Some(*file);
        let is_unsaved = |file: &&Value| !was_saved(&path(file)) && !on_disk.contains(&path(file));
        let is_gone = |file: &Value| was_saved(&path(file)) && !on_disk.contains(&path(file));

        let shown = values(&self.threads, &self.doc.transact());
        let mut changed: HashSet<_> =
            comments.iter().filter(is_new).map(|file| thread_id(file).to_owned()).collect();
        changed.extend(shown.iter().filter(|(_, thread)| replies(thread).any(is_gone)).map(id));
        if changed.is_empty() {
            return Ok(());
        }

        let mut threads = assemble_threads(&comments);
        let present: HashSet<_> = threads.iter().map(id).collect();
        threads.retain(|(id, _)| changed.contains(id));
        for (id, thread) in &mut threads {
            let shown = shown.iter().find(|(other, _)| other == id);
            let unsaved = shown.into_iter().flat_map(|(_, thread)| replies(thread));
            if let Some(comments) = thread["comments"].as_array_mut() {
                comments.extend(unsaved.filter(is_unsaved).cloned());
            }
        }
        let is_shown = |id: &String| shown.iter().any(|(other, _)| other == id);
        let fresh: Vec<_> = threads.iter().filter(|(id, _)| !is_shown(id)).cloned().collect();
        let saved = shown.iter().map(id).filter(|id| was_saved(&self.comment_path(id)));
        let gone: Vec<_> = saved.filter(|id| !present.contains(id)).collect();
        {
            let mut txn = self.doc.transact_mut_with(origin::FILES);
            for (id, thread) in &threads {
                set(&self.threads, &mut txn, id, thread);
            }
            for id in &gone {
                self.threads.remove(&mut txn, id);
            }
        }
        let folder = self.comments();
        files.side.retain(|path, _| !path.starts_with(&folder) || on_disk.contains(path));
        for file in &comments {
            if changed.contains(thread_id(file)) && present.contains(thread_id(file)) {
                files.side.insert(path(file), file.clone());
            }
        }
        if fresh.is_empty() && gone.is_empty() {
            return Ok(());
        }
        self.edit(origin::FILES, |tr| {
            let size = tr.doc.content().size();
            tr.remove_marks(0, size, |mark| {
                let id = mark.attrs().get("id").and_then(Value::as_str);
                mark.name() == "comment" && id.is_some_and(|id| gone.iter().any(|gone| gone == id))
            })?;
            tr.doc = restore_threads(&tr.doc, &[], &fresh)?.doc;
            Ok(())
        })
    }

    /// Replace the whole document, such as with an earlier version of it. Open threads stay where their
    /// text still is. The open suggestions are those of that version: the ones that are open now are about
    /// the text that goes. The page finds `mark` with the change, to know it as its own.
    pub fn replace_all(
        &self,
        markdown: &str,
        suggestions: &[SuggestionFile],
        mark: Option<&str>,
    ) -> Result<()> {
        if self.has_conflict() {
            let message = "The file has git conflicts. Resolve them first.";
            return Err(Error::Call(message.into()).into());
        }
        let parsed = parse(markdown)?;
        let threads: Vec<_> = values(&self.threads, &self.doc.transact());
        let original = Node::from_json(&parsed.doc)?;
        let restored = restore_threads(&original, suggestions, &threads)?;
        // The review state stays what it is.
        let state = self.review_state();
        let frontmatter = parsed.frontmatter.map(|text| with_status(&text, state));
        self.write_all(restored.doc, &frontmatter, |txn| {
            if let Some(mark) = mark {
                set(&self.meta, txn, "restored", &json!(mark));
            }
            for SuggestionFile { suggestion, .. } in suggestions {
                if !restored.lost_suggestions.contains(&suggestion.id) {
                    set(&self.suggestions, txn, &suggestion.id, &json!(suggestion));
                }
            }
        })
    }

    fn write_all(
        &self,
        doc: Node,
        frontmatter: &Option<String>,
        also: impl FnOnce(&mut TransactionMut),
    ) -> Result<()> {
        let mut tr = Transform::new(doc);
        assign_block_ids(&mut tr)?;
        let mut undo = self.undo();
        {
            let mut txn = self.doc.transact_mut_with(origin::PERSON);
            set(&self.meta, &mut txn, "frontmatter", &json!(frontmatter));
            self.set_conflict(&mut txn, None);
            also(&mut txn);
            Tree::write(&mut txn, &self.root, &tr.doc);
        }
        undo.manager.clear_all();
        undo.steps.clear();
        self.count_undo(&undo);
        Ok(())
    }

    /// Write the text that was chosen for a file with git conflicts, as it is.
    pub fn resolve_conflict(&self, markdown: &str) -> Result<()> {
        if has_conflicts(markdown) {
            let message = "The text still has conflict markers.";
            return Err(Error::Call(message.into()).into());
        }
        let parsed = parse(markdown)?;
        let doc = Node::from_json(&parsed.doc)?;
        let mut files = self.files();
        // The file comes first: until then, it has the conflicts.
        write_file(&self.path, markdown)?;
        files.base = Some(markdown.into());
        self.write_all(doc, &parsed.frontmatter, |_| {})
    }

    fn set_conflict(&self, txn: &mut TransactionMut, text: Option<&str>) {
        set(&self.meta, txn, "conflict", &json!(text.is_some()));
        match text {
            Some(text) => {
                set(&self.meta, txn, "conflictText", &json!(text));
                set(&self.meta, txn, "conflictRev", &json!(conflict_rev(text)));
            }
            None => {
                self.meta.remove(txn, "conflictText");
                self.meta.remove(txn, "conflictRev");
            }
        }
    }

    /// When the review state changed, a `status` in the frontmatter follows it.
    fn follow_status(&self, files: &mut Files) {
        let state = self.review_state();
        if files.status == state {
            return;
        }
        files.status = state;
        if let Some(frontmatter) = self.frontmatter() {
            let new = with_status(&frontmatter, state);
            if new != frontmatter {
                self.set_meta("frontmatter", &json!(new), origin::UNSAVED);
            }
        }
    }

    /// Write every file that changed, and give their paths. The caller has merged what is on disk
    /// before.
    pub fn save(&self) -> Result<Vec<PathBuf>> {
        let mut files = self.files();
        // A file with git conflicts, or in another encoding, is never written, and one that is gone only
        // when asked.
        if self.has_conflict() || self.is_not_utf8() || self.is_gone() {
            return Ok(Vec::new());
        }
        self.follow_status(&mut files);
        let node = self.node()?;
        let mut written = Vec::new();
        let markdown = self.write_markdown(&mut files, &node, Suggestions::Original);
        if files.base.as_deref() != Some(&*markdown) || files.is_lost {
            write_file(&self.path, &markdown)?;
            files.base = Some(markdown);
            files.is_lost = false;
            written.push(self.path.clone());
        }

        self.note_settled(&node);
        let wanted = self.side_files(&mut files, &node)?;
        for (path, file) in &wanted {
            let last = files.side.get(path);
            if last != Some(file) {
                // Only what changed differs, also in a file that someone else wrote.
                let file = last.map_or_else(|| file.clone(), |last| any::in_order_of(last, file));
                write_file(path, json_text(&file))?;
                files.side.insert(path.clone(), file.clone());
                written.push(path.clone());
            }
        }
        let gone: Vec<_> =
            files.side.keys().filter(|path| !wanted.contains_key(*path)).cloned().collect();
        for path in gone {
            remove_file(&path)?;
            files.side.remove(&path);
            written.push(path);
        }
        Ok(written)
    }

    /// The open suggestions, as their files hold them.
    pub fn suggestion_files(&self) -> Result<Vec<SuggestionFile>> {
        self.suggestions_in(&self.node()?)
    }

    fn suggestions_in(&self, node: &Node) -> Result<Vec<SuggestionFile>> {
        let known = values(&self.suggestions, &self.doc.transact());
        let now = crate::time::now();
        Ok(extract_suggestions(node, |id, attrs| {
            let known = known.iter().find(|(known, _)| known == id);
            let known = known.and_then(|(_, known)| Suggestion::deserialize(known).ok());
            known.unwrap_or_else(|| suggestion_of(id, attrs, &now))
        })?)
    }

    fn side_files(&self, files: &mut Files, node: &Node) -> Result<BTreeMap<PathBuf, Value>> {
        let mut wanted = BTreeMap::new();
        let known = values(&self.suggestions, &self.doc.transact());
        let suggestions = self.suggestions_in(node)?;
        for file in suggestions.iter().filter(|file| is_file_name(&file.suggestion.id)) {
            wanted.insert(self.suggestion_path(&file.suggestion.id), json!(file));
        }
        // Those that were accepted or rejected.
        let is_open = |id: &String| suggestions.iter().any(|file| file.suggestion.id == *id);
        let settled: Vec<_> = known.iter().map(|(id, _)| id).filter(|id| !is_open(id)).collect();
        if !settled.is_empty() {
            let mut txn = self.doc.transact_mut_with(origin::UNSAVED);
            for id in settled {
                self.suggestions.remove(&mut txn, id);
            }
        }

        let anchors = comment_anchors(node)?;
        for (id, thread) in values(&self.threads, &self.doc.transact()) {
            let anchor = anchors.iter().find(|(other, _)| *other == id);
            let anchor =
                anchor.map_or_else(|| thread["anchor"].clone(), |(_, anchor)| json!(anchor));
            for file in comment_files(&id, &thread, anchor) {
                if is_file_name(id_of(&file)) {
                    wanted.insert(self.comment_path(id_of(&file)), file);
                }
            }
        }

        let state = self.review_state();
        if files.review.is_some() || state != ReviewState::Draft {
            let Review { reviewers, decisions } = files.review.get_or_insert_default().clone();
            let review =
                json!({ "state": state.name(), "reviewers": reviewers, "decisions": decisions });
            wanted.insert(self.review_path(), review);
        }
        Ok(wanted)
    }
}

/// Elements whose children belong together, or that cannot be empty: where the
/// person wrote in one that Claude made, Undo Claude keeps it with all it holds.
const WHOLE: &[&str] = &[
    "details",
    "detailsContent",
    "table",
    "tableRow",
    "tableCell",
    "tableHeader",
    "listItem",
    "taskItem",
];

fn claude_undo() -> UndoManager<()> {
    let tracked = HashSet::from([Origin::from(origin::TOOL)]);
    UndoManager::with_options(yrs::undo::Options {
        // A step goes on until `reset`.
        capture_timeout_millis: u64::MAX,
        tracked_origins: tracked,
        keep_others: Some(WHOLE),
        ..Default::default()
    })
}

fn restore_threads(
    original: &Node,
    suggestions: &[SuggestionFile],
    threads: &[(String, Value)],
) -> crate::Result<crate::Restored> {
    let open = threads.iter().filter(|(_, thread)| thread["status"] == "open");
    let anchors: Vec<_> = open
        .filter_map(|(id, thread)| {
            Some((id.as_str(), Anchor::deserialize(&thread["anchor"]).ok()?))
        })
        .collect();
    restore(original, suggestions, anchors.iter().map(|(id, anchor)| (*id, anchor)))
}

fn get(map: &MapRef, txn: &impl ReadTxn, name: &str) -> Value {
    match map.get(txn, name) {
        Some(Out::Any(value)) => any::to_json(&value).unwrap_or_default(),
        _ => Value::Null,
    }
}

fn set(map: &MapRef, txn: &mut TransactionMut, name: &str, value: &Value) {
    map.insert(txn, name, any::from_json(value));
}

fn values(map: &MapRef, txn: &impl ReadTxn) -> Vec<(String, Value)> {
    let values = map.iter(txn).filter_map(|(name, value)| match value {
        Out::Any(value) => Some((name.to_string(), any::to_json(&value)?)),
        _ => None,
    });
    values.collect()
}

fn id<T>((id, _): &(String, T)) -> String {
    id.clone()
}

/// The comments of a thread, with the first one.
fn replies(thread: &Value) -> impl Iterator<Item = &Value> {
    thread["comments"].as_array().into_iter().flatten()
}

fn id_of(file: &Value) -> &str {
    file["id"].as_str().unwrap_or_default()
}

/// Whether an id can name a file. It can come from a page or from someone else's repository.
fn is_file_name(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && !id.contains(['/', '\\', '\0', ':'])
}

/// Whether a file has git conflicts, as the page finds them too.
pub fn has_conflicts(text: &str) -> bool {
    parse_conflicts(text).iter().any(|part| matches!(part, Part::Conflict(_)))
}

/// Tells one text with conflicts from another, so that a choice for an older one can be refused.
pub fn conflict_rev(text: &str) -> String {
    Sha256::digest(text).iter().take(8).map(|byte| format!("{byte:02x}")).collect()
}

fn read_text(path: &Path) -> io::Result<Option<String>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// `None` also for a file that is not JSON.
fn read_json(path: &Path) -> io::Result<Option<Value>> {
    Ok(read_text(path)?.and_then(|text| parse_json(&text)))
}

/// JavaScript can write half of a letter that takes two units, which is refused here: put the
/// replacement character for it.
fn parse_json(text: &str) -> Option<Value> {
    serde_json::from_str(text).or_else(|_| serde_json::from_str(&whole_letters(text))).ok()
}

fn whole_letters(text: &str) -> String {
    let unit = |at: usize| {
        let digits = text.get(at..at + 6)?.strip_prefix("\\u")?;
        u16::from_str_radix(digits, 16).ok()
    };
    let mut result = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(next) = text[at..].chars().next() {
        let size = match unit(at) {
            Some(0xD800..=0xDBFF) if matches!(unit(at + 6), Some(0xDC00..=0xDFFF)) => 12,
            Some(0xD800..=0xDFFF) => {
                result.push('\u{FFFD}');
                at += 6;
                continue;
            }
            Some(_) => 6,
            // An escaped character is never the start of another escape.
            None if next == '\\' => 1 + text[at + 1..].chars().next().map_or(0, char::len_utf8),
            None => next.len_utf8(),
        };
        result.push_str(&text[at..at + size]);
        at += size;
    }
    result
}

/// The JSON files in a folder, in the order of their names.
fn read_all(folder: &Path) -> io::Result<Vec<Value>> {
    let Ok(entries) = fs::read_dir(folder) else { return Ok(Vec::new()) };
    let paths = entries.filter_map(|entry| Some(entry.ok()?.path()));
    let mut paths: Vec<_> =
        paths.filter(|path| path.extension().is_some_and(|end| end == "json")).collect();
    paths.sort();
    let mut files = Vec::new();
    for path in paths {
        files.extend(read_json(&path)?.filter(|file| is_file_name(id_of(file))));
    }
    Ok(files)
}

/// JSON with an indent and a line end, so that git shows small differences.
pub fn json_text(value: &Value) -> String {
    format!("{value:#}\n")
}

/// Write a file next to its place and move it there, so that nobody reads a half of it.
pub fn write_file(path: &Path, data: impl AsRef<[u8]>) -> io::Result<()> {
    write_atomic(path, data.as_ref())
}

/// A line `status: In review`, in parts: what is before the value, a quote, the value, the quote and
/// spaces after it.
fn status_line(line: &str) -> Option<(&str, &str, &str, &str)> {
    let is_blank = |char| matches!(char, ' ' | '\t');
    let key = line.get(..7).filter(|key| key.eq_ignore_ascii_case("status:"))?;
    let rest = line[key.len()..].trim_start_matches(is_blank);
    let (before, value) = line.split_at(line.len() - rest.len());
    let quote = value.get(..1).filter(|quote| matches!(*quote, "\"" | "'")).unwrap_or_default();
    let trimmed = value.trim_end_matches(is_blank);
    let inside = trimmed.strip_prefix(quote)?.strip_suffix(quote)?;
    Some((before, quote, inside, &value[trimmed.len()..]))
}

fn status_of(frontmatter: &str) -> Option<ReviewState> {
    let line = frontmatter.lines().find_map(status_line);
    line.and_then(|(_, _, value, _)| ReviewState::from_words(value))
}

/// Frontmatter in which `status`, if it is there and is a review state, is this one.
fn with_status(frontmatter: &str, state: ReviewState) -> String {
    let mut is_done = false;
    let lines = frontmatter.split('\n').map(|line| {
        let (text, end) = line.strip_suffix('\r').map_or((line, ""), |text| (text, "\r"));
        let Some((before, quote, value, after)) = status_line(text).filter(|_| !is_done) else {
            return line.to_owned();
        };
        is_done = true;
        match ReviewState::from_words(value) {
            Some(current) if current != state => {
                format!("{before}{quote}{}{quote}{after}{end}", state.name())
            }
            _ => line.to_owned(),
        }
    });
    lines.collect::<Vec<_>>().join("\n")
}
