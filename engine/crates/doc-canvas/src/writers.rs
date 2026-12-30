//! Several Claudes in one document. The subagents of a session call the tools over the one connection that it has,
//! so a hook of the plugin adds the id of the one that calls ([`ARGUMENT`]). Each keeps to its own passages: the
//! first one that writes in a passage has it until it ends. The Claude that the person talks with has no id, and may
//! write anywhere, because it gave the others their work.
//!
//! For each of them there is a file while it works. A hook takes it away when the subagent ends.

use canvas_engine::LiveDoc;
use canvas_engine::yrs::{Doc, sync::Awareness};
use doc_live::{Live, changed_passages, passage_title};
use doc_model::Node;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

/// The name under which the hook adds the id. No description of a tool has it.
pub const ARGUMENT: &str = "_writer";
/// How long a passage is kept for one of which nothing is heard, such as when hooks do not run.
const IDLE: Duration = Duration::from_secs(15 * 60);
/// How often to look who has ended.
pub const LOOK: Duration = Duration::from_secs(1);
/// Pages forget someone after half a minute.
const SHOW_AGAIN: Duration = Duration::from_secs(10);

/// The folder of the files, in that of the canvas.
fn folder(state: &Path) -> PathBuf {
    state.join("writers")
}

/// The file of one, when its id can be the name of a file.
fn file(folder: &Path, id: &str) -> Option<PathBuf> {
    let is_plain = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_');
    (!id.is_empty() && id.len() <= 100 && id.bytes().all(is_plain)).then(|| folder.join(id))
}

/// What the hook answers before a tool is called: the same arguments with the id of the subagent. The Claude that
/// the person talks with has none, and then there is nothing to add. It decides nothing about permissions.
pub fn mark(hook: &Value) -> Option<Value> {
    let id = hook["agent_id"].as_str().filter(|id| !id.is_empty())?;
    let mut input = hook["tool_input"].as_object()?.clone();
    input.insert(ARGUMENT.into(), id.into());
    let output = json!({ "hookEventName": "PreToolUse", "updatedInput": input });
    Some(json!({ "hookSpecificOutput": output }))
}

/// What the hook does when a subagent ends.
pub fn end(hook: &Value, state: &Path) {
    let file = hook["agent_id"].as_str().and_then(|id| file(&folder(state), id));
    // It is not there for one that has not written.
    let _ = file.map(fs::remove_file);
}

struct Place {
    awareness: Awareness,
    doc: Weak<LiveDoc>,
    shown: Instant,
}

struct Writer {
    number: usize,
    /// Its file, when it could be written.
    file: Option<PathBuf>,
    heard: Instant,
    /// How many calls of it run now.
    calls: usize,
    /// Its passages: documents, and the headings there.
    passages: HashSet<(String, String)>,
    /// Where the pages show it, by document.
    places: HashMap<String, Place>,
}

impl Writer {
    fn is_here(&self) -> bool {
        self.calls > 0
            || self.heard.elapsed() < IDLE && self.file.as_ref().is_none_or(|file| file.exists())
    }

    /// What the other Claudes are told that it is called.
    fn name(&self) -> String {
        format!("Claude {}", self.number)
    }

    /// Its name on the page.
    fn shown_name(&self) -> String {
        format!("AI {}", self.number)
    }

    fn leave(&mut self) {
        for (_, mut place) in self.places.drain() {
            place.awareness.clean_local_state();
            show(&place);
        }
    }
}

/// Tell the pages.
fn show(place: &Place) {
    let Some(doc) = place.doc.upgrade() else { return };
    let me = place.awareness.client_id();
    // It only shows something, so the work goes on when it fails.
    if let Ok(update) = place.awareness.update_with_clients([me]) {
        let _ = doc.awareness().apply_update_with(update, "writer");
    }
}

pub struct Writers {
    folder: PathBuf,
    /// Never locked by someone who then waits for a document: a change takes it while it has one.
    all: Mutex<HashMap<String, Writer>>,
}

impl Writers {
    pub fn new(state: &Path) -> Self {
        Self { folder: folder(state), all: Mutex::default() }
    }

    fn all(&self) -> MutexGuard<'_, HashMap<String, Writer>> {
        self.all.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// Whoever calls a tool now, until the answer is dropped.
    pub fn arrive(self: &Arc<Self>, id: &str) -> Hand {
        let mut all = self.all();
        tidy(&mut all);
        let path = file(&self.folder, id);
        let numbers: HashSet<usize> = all.values().map(|writer| writer.number).collect();
        // The one that the person talks with is the first.
        let number = (2..).find(|number| !numbers.contains(number)).unwrap_or(2);
        let writer = all.entry(id.into()).or_insert_with(|| Writer {
            number,
            file: None,
            heard: Instant::now(),
            calls: 0,
            passages: HashSet::new(),
            places: HashMap::new(),
        });
        writer.calls += 1;
        writer.heard = Instant::now();
        // One that was woken again after it ended has none.
        writer.file = path.filter(|path| {
            path.exists()
                || fs::create_dir_all(&self.folder).and_then(|()| fs::write(path, "")).is_ok()
        });
        Hand { writers: self.clone(), id: id.into() }
    }

    /// Let go of those that ended, and show the others again.
    pub fn look(&self) {
        let mut all = self.all();
        tidy(&mut all);
        for place in all.values_mut().flat_map(|writer| writer.places.values_mut()) {
            if place.shown.elapsed() >= SHOW_AGAIN
                && let Some(state) = place.awareness.local_state_raw()
            {
                place.awareness.set_local_state_raw(state);
                place.shown = Instant::now();
                show(place);
            }
        }
    }

    /// Whether one that did something is still at work.
    pub fn is_here(&self, id: &str) -> bool {
        self.all().get(id).is_some_and(Writer::is_here)
    }

    /// Take away what those left that worked with an engine that has ended.
    pub fn clear(&self) {
        for entry in fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            let age = entry.metadata().and_then(|file| file.modified()).ok();
            let age = age.and_then(|changed| changed.elapsed().ok());
            if age.is_some_and(|age| age > Duration::from_secs(24 * 3600)) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

fn tidy(all: &mut HashMap<String, Writer>) {
    all.retain(|_, writer| {
        let is_here = writer.is_here();
        if !is_here {
            writer.leave();
        }
        is_here
    });
}

/// One of several Claudes, while it calls a tool.
pub struct Hand {
    writers: Arc<Writers>,
    id: String,
}

impl Hand {
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Whether no other one writes in a document.
    pub fn is_alone(&self, document: &str) -> bool {
        let mut all = self.writers.all();
        tidy(&mut all);
        let mut others = all.iter().filter(|(id, _)| **id != self.id);
        !others.any(|(_, other)| other.passages.iter().any(|(path, _)| path == document))
    }

    /// Take the passages that a change is in. The error says which of them another one has, for Claude.
    pub fn take(&self, document: &str, before: &Node, after: &Node) -> Result<(), String> {
        let mut all = self.writers.all();
        tidy(&mut all);
        let passages: Vec<_> = changed_passages(before, after).into_iter().collect();
        for passage in &passages {
            let key = (document.to_owned(), passage.clone());
            let holder =
                all.iter().find(|(id, other)| **id != self.id && other.passages.contains(&key));
            if let Some((_, holder)) = holder {
                let title =
                    passage_title(before, passage).or_else(|| passage_title(after, passage));
                let place = title.map_or("the part before the first heading".into(), |title| {
                    format!("\"{title}\"")
                });
                return Err(format!(
                    "{} is writing in {place}, so nothing was changed. Keep to your own section, and say what \
                     should change there when you report back.",
                    holder.name()
                ));
            }
        }
        if let Some(writer) = all.get_mut(&self.id) {
            writer
                .passages
                .extend(passages.into_iter().map(|passage| (document.to_owned(), passage)));
        }
        Ok(())
    }

    /// Show in the pages of a document where it works. Without a status it is there and thinks.
    pub fn show(
        &self,
        document: &str,
        shared: &Arc<LiveDoc>,
        live: &Live,
        status: Option<&str>,
        range: Option<(usize, usize)>,
    ) {
        // Before the lock: a change of the document waits for that lock while it has the document.
        let at = range.and_then(|(from, to)| live.cursor(from, to));
        let mut all = self.writers.all();
        let Some(writer) = all.get_mut(&self.id) else { return };
        let name = writer.shown_name();
        let known = writer
            .places
            .get(document)
            .is_some_and(|place| place.doc.upgrade().is_some_and(|doc| Arc::ptr_eq(&doc, shared)));
        if !known {
            let place = Place {
                awareness: Awareness::new(Doc::new()),
                doc: Arc::downgrade(shared),
                shown: Instant::now(),
            };
            writer.places.insert(document.into(), place);
        }
        let Some(place) = writer.places.get_mut(document) else { return };
        // While it thinks, only its cursor stays, at the end of what it did last.
        let last = || {
            let state = place.awareness.local_state::<Value>()?;
            let head = Some(&state["cursor"]["head"]).filter(|head| !head.is_null())?;
            Some(json!({ "anchor": head, "head": head }))
        };
        let cursor = at.clone().or_else(last);
        let mut state = json!({
            "user": { "name": name, "color": "#c2410c", "kind": "claude" },
            "working": at,
            "cursor": cursor,
        });
        if let Some(status) = status {
            state["status"] = status.into();
        }
        let _ = place.awareness.set_local_state(state);
        place.shown = Instant::now();
        show(place);
    }
}

impl Drop for Hand {
    fn drop(&mut self) {
        if let Some(writer) = self.writers.all().get_mut(&self.id) {
            writer.calls = writer.calls.saturating_sub(1);
            writer.heard = Instant::now();
        }
    }
}
