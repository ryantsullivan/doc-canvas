//! How Claude hears of what people ask in the pages. A hook of the plugin (`hooks/listen.mjs`) waits in
//! the background of a session and wakes it; the files of [`Claims`] tell the hook what for. The pages
//! are told whether Claude listens, and what it has read, so that they never say that a comment
//! reached Claude when it did not.

use crate::claims::{Claim, Claims, HEARTBEAT, Pending, Studio, is_awaited, touch};
use crate::docs::Docs;
use crate::frame::Frame;
use canvas_engine::Engine;
use canvas_engine::os::{create_private, parent_of, replace};
use doc_live::{Live, needs_claude, origin};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;

const ROUND: Duration = Duration::from_secs(1);
/// How long Claude can take over what one `await_requests` brought before it asks for more.
const AWAIT_GAP: Duration = Duration::from_secs(120);
/// How long the hook can take to start after a document was opened.
const HOOK_WAIT: Duration = Duration::from_secs(20);
const PROTOCOL_VERSION: u32 = 1;

/// The ids of the comments that people have posted, or sent to Claude, in a page since this started.
/// Those that come from the disk are not this person's words.
#[derive(Default)]
pub struct Posted {
    ids: Mutex<HashSet<String>>,
    changed: Notify,
}

impl Posted {
    pub fn add(&self, comment: String) {
        self.ids.lock().unwrap().insert(comment);
        self.changed.notify_one();
    }

    fn has(&self, comment: &str) -> bool {
        self.ids.lock().unwrap().contains(comment)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Holder {
    Here,
    Elsewhere,
}

pub struct Link {
    pub claims: Claims,
    /// Names this run. Claims have it, and end with it.
    instance: String,
    owner: u32,
    above: Option<u32>,
    session: String,
    began: SystemTime,
    /// What this canvas writes of itself.
    file: PathBuf,
    /// Where the hooks find the page.
    page_file: PathBuf,
    docs: Arc<Docs>,
    frame: Arc<Frame>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    is_stopped: bool,
    /// The document, or `*`, of each `await_requests` that waits.
    awaiting: Vec<String>,
    /// When the last one ended.
    awaited: Option<Instant>,
    /// A hook has listened for this session, so it is only away for a moment when none does.
    was_heard: bool,
    /// When the first document was opened.
    opened: Option<Instant>,
    /// What the files have.
    studio: String,
    page: String,
    written: Option<Instant>,
    /// What was handed to Claude although no claim could be written, so that nothing comes twice.
    delivered: HashSet<String>,
}

/// What another session got to first, and what could not be recorded, by the keys.
#[derive(Default)]
pub struct Taken {
    pub lost: HashSet<String>,
    unrecorded: HashSet<String>,
}

impl Link {
    pub fn new(docs: Arc<Docs>, frame: Arc<Frame>) -> Self {
        let folder = docs.workspace.state_dir();
        let claims = Claims::new(folder.clone());
        let owner = parent_of(std::process::id()).unwrap_or_default();
        Self {
            instance: format!("{:016x}", rand::random::<u64>()),
            owner,
            above: parent_of(owner),
            session: std::env::var("CLAUDE_CODE_SESSION_ID").unwrap_or_default(),
            began: SystemTime::now(),
            file: claims.studios_folder().join(format!("{}.json", std::process::id())),
            page_file: folder.join("studio.json"),
            claims,
            docs,
            frame,
            state: Mutex::default(),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// Keep the files and the pages up to date while the engine runs.
    pub fn start(self: &Arc<Self>, engine: &Arc<Engine>) {
        self.claims.prune();
        self.refresh(engine);
        let (link, engine) = (self.clone(), engine.clone());
        tokio::spawn(async move {
            loop {
                let _ = tokio::time::timeout(ROUND, link.docs.posted.changed.notified()).await;
                let (link, engine) = (link.clone(), engine.clone());
                let round = tokio::task::spawn_blocking(move || link.refresh(&engine));
                if !matches!(round.await, Ok(true)) {
                    break;
                }
            }
        });
    }

    /// Tell the open pages that nobody listens, and take the files away.
    pub fn stop(&self) {
        self.state().is_stopped = true;
        for (_, live) in self.docs.open_documents() {
            show(&live, &[("claudeListening", json!(false))]);
        }
        let _ = fs::remove_file(&self.file);
        // Another canvas can have written its own meanwhile.
        let page = fs::read_to_string(&self.page_file).ok();
        let page: Option<Value> = page.and_then(|text| serde_json::from_str(&text).ok());
        if page.is_some_and(|page| page["pid"] == std::process::id()) {
            let _ = fs::remove_file(&self.page_file);
        }
    }

    /// Count Claude as listening to a document, or to all, until the answer is dropped.
    pub fn listen<'a>(&'a self, engine: &'a Arc<Engine>, document: Option<&str>) -> Listening<'a> {
        let document = document.unwrap_or("*").to_owned();
        self.state().awaiting.push(document.clone());
        // It is written first, so that the hook leaves what comes to the tool.
        self.refresh(engine);
        Listening { link: self, document }
    }

    /// Whether a request is with this session, with another one, or with nobody. What was posted in the
    /// page of another session is with that one while it listens, even before it wakes; what was posted
    /// in both is with the first that claims it.
    pub fn holder(&self, request: &Pending) -> Option<Holder> {
        let key = request.key();
        if self.claims.holds(&key, &self.instance) {
            return Some(Holder::Here);
        }
        let studios = self.claims.studios();
        if self.claims.holder(&key, &studios).is_some() {
            return Some(Holder::Elsewhere);
        }
        if self.docs.posted.has(&request.comment_id) {
            return None;
        }
        let is_theirs = |studio: &Studio| {
            let is_it = |posted: &&Pending| posted.comment_id == request.comment_id;
            let Some(posted) = studio.posted.iter().find(is_it) else { return false };
            let is_waking =
                |posted: &Pending| self.claims.is_waking(&posted.key(), &studio.instance);
            is_awaited(&studio.awaiting, &posted.doc)
                || self.claims.has_listener(&studio.instance)
                || studio.posted.iter().any(is_waking)
        };
        let mut others = studios.iter().filter(|studio| studio.instance != self.instance);
        others.any(is_theirs).then_some(Holder::Elsewhere)
    }

    /// Whether Claude was given a request already, here or in another session.
    pub fn is_handed(&self, request: &Pending) -> bool {
        self.state().delivered.contains(&request.key()) || self.holder(request).is_some()
    }

    /// Record that Claude reads these requests through a tool, so that no hook brings them again.
    pub fn take(&self, engine: &Arc<Engine>, requests: &[&Pending]) -> Taken {
        let mut taken = Taken::default();
        for key in requests.iter().map(|request| request.key()) {
            if self.claims.claim(&key, &self.instance) == Claim::Unrecorded {
                taken.unrecorded.insert(key);
            } else if self.claims.holds(&key, &self.instance) {
                self.claims.mark_seen(&key, &self.instance);
            } else {
                taken.lost.insert(key);
            }
        }
        self.state().delivered.extend(taken.unrecorded.iter().cloned());
        self.refresh(engine);
        taken
    }

    /// Bring the files and what the pages show up to date. Gives whether the engine still runs.
    pub fn refresh(&self, engine: &Arc<Engine>) -> bool {
        let documents = self.docs.open_documents();
        // A round at a time, so that none writes what another one has replaced.
        let mut state = self.state();
        if state.is_stopped {
            return false;
        }
        let waiting: Vec<_> = documents.iter().map(|(path, live)| waiting_in(path, live)).collect();
        let open: Vec<_> = documents.iter().map(|(path, _)| path.clone()).collect();
        let posted = waiting.iter().flatten();
        let posted = posted.filter(|request| self.docs.posted.has(&request.comment_id));
        self.publish(engine, &mut state, open, posted.cloned().collect());

        let is_listening = self.claims.has_listener(&self.instance);
        state.was_heard |= is_listening;
        if !documents.is_empty() {
            state.opened.get_or_insert_with(Instant::now);
        }
        // A hook that has just woken Claude is gone until Claude has read the request.
        let is_waking = |request: &Pending| self.claims.is_waking(&request.key(), &self.instance);
        let has_hook = is_listening || waiting.iter().flatten().any(is_waking);
        let deaf = if has_hook { None } else { self.why_deaf(&state) };
        let studios = self.claims.studios();
        for ((path, live), waiting) in documents.iter().zip(&waiting) {
            let is_awaited = is_awaited(&state.awaiting, path);
            let ids = |is_one: &dyn Fn(&Pending) -> bool| {
                let ids = waiting.iter().filter(|request| is_one(request));
                let mut ids: Vec<_> = ids.map(|request| request.comment_id.as_str()).collect();
                ids.sort_unstable();
                json!(ids)
            };
            let seen = ids(&|request| self.claims.is_seen(&request.key(), &studios));
            // The tool hands over every request, the hook only those that were posted here.
            let queued = ids(&|request| !is_awaited && !self.docs.posted.has(&request.comment_id));
            show(
                live,
                &[
                    ("claudeListening", json!(is_awaited || has_hook)),
                    ("claudeDeaf", json!(deaf.filter(|_| !is_awaited))),
                    ("claudeSeen", seen),
                    ("claudeQueued", queued),
                ],
            );
        }
        true
    }

    /// Why comments cannot wake this session at all; nothing when Claude is only busy or starting.
    fn why_deaf(&self, state: &State) -> Option<&'static str> {
        let is_past = |since: Option<Instant>, wait| since.is_some_and(|at| at.elapsed() > wait);
        if state.was_heard || (state.awaited.is_some() && !is_past(state.awaited, AWAIT_GAP)) {
            return None;
        }
        let why = self.claims.declined(&self.instance);
        why.or(is_past(state.opened, HOOK_WAIT).then_some("no-hook"))
    }

    fn publish(
        &self,
        engine: &Arc<Engine>,
        state: &mut State,
        open: Vec<String>,
        posted: Vec<Pending>,
    ) {
        let pid = std::process::id();
        let mut page = json!({
            "pid": pid,
            "port": engine.public_page().0,
            "url": engine.link(""),
            "startedAt": doc_live::time::format(self.began),
            "protocol": PROTOCOL_VERSION,
            "open": open,
        });
        if let Some(port) = self.frame.port() {
            page["framePort"] = port.into();
        }
        let page = text_of(&page);
        // When a file cannot be written, the next round tries again.
        if page != state.page && write_private(&self.page_file, &page).is_ok() {
            state.page = page;
        }
        let studio = text_of(&json!(Studio {
            pid,
            owner: self.owner,
            above: self.above,
            session: self.session.clone(),
            instance: self.instance.clone(),
            began: self.began.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
            awaiting: state.awaiting.clone(),
            open,
            posted,
        }));
        if studio != state.studio {
            if write_private(&self.file, &studio).is_ok() {
                state.studio = studio;
                state.written = Some(Instant::now());
            }
        } else if state.written.is_none_or(|at| at.elapsed() >= HEARTBEAT) {
            touch(&self.file);
            state.written = Some(Instant::now());
        }
    }
}

pub struct Listening<'a> {
    link: &'a Link,
    document: String,
}

impl Drop for Listening<'_> {
    fn drop(&mut self) {
        let mut state = self.link.state();
        if let Some(at) = state.awaiting.iter().position(|other| *other == self.document) {
            state.awaiting.remove(at);
        }
        state.awaited = Some(Instant::now());
        self.link.docs.posted.changed.notify_one();
    }
}

/// The comments in a document that wait for Claude.
fn waiting_in(path: &str, live: &Live) -> Vec<Pending> {
    let threads = crate::docs::typed(&live.threads()).into_iter();
    threads.filter(needs_claude).filter_map(|thread| Pending::of(path, &thread)).collect()
}

/// Change what the page shows of Claude, where it differs. None of it is in a file.
fn show(live: &Live, values: &[(&str, Value)]) {
    for (name, value) in values {
        if live.meta(name) != *value {
            live.set_meta(name, value, origin::UNSAVED);
        }
    }
}

fn text_of(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default() + "\n"
}

/// Write a file that only this user can read, because the address of the page opens it for anyone.
fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    fs::create_dir_all(path.parent().unwrap_or(path))?;
    let temporary = path.with_extension(format!("{:016x}.tmp", rand::random::<u64>()));
    let mut file = create_private(&temporary)?;
    let written = file.write_all(text.as_bytes());
    // Windows does not move a file that is open.
    drop(file);
    written.and_then(|()| replace(&temporary, path)).inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}
