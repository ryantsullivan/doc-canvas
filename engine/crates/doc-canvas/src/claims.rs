//! The small files through which the canvas and the hooks of the plugin tell each other who is there
//! and who has which request. `hooks/claims.mjs` says what each file is for, and has the same rules:
//! change both together.

use crate::workspace::read;
use canvas_engine::docs::write_atomic;
use canvas_engine::hub::pid_alive;
use doc_live::Thread;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// How often the canvas writes its file again, to show that it runs.
pub const HEARTBEAT: Duration = Duration::from_secs(10);
/// How old a file can be and still count.
const STALE: Duration = Duration::from_secs(60);
/// How long Claude can take to read a request after it was woken for it.
const WAKE_GRACE: Duration = Duration::from_secs(120);
/// How long a session without a canvas remembers what it was told.
const SESSION_CLAIM: Duration = Duration::from_secs(7 * 24 * 3600);
const SESSION: &str = "session:";

/// A comment that waits for Claude, as the hooks read it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub doc: String,
    pub thread_id: String,
    pub comment_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default)]
    pub quote: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<doc_live::AnchorPart>,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub created_at: String,
}

impl Pending {
    /// The last comment of a thread.
    pub fn of(document: &str, thread: &Thread) -> Option<Self> {
        let last = thread.comments.last()?;
        Some(Self {
            doc: document.into(),
            thread_id: thread.id.clone(),
            comment_id: last.id.clone(),
            author: Some(last.author.name.clone()).filter(|name| !name.is_empty()),
            quote: thread.anchor.quote.clone(),
            part: thread.anchor.part.clone(),
            body: last.body.clone(),
            created_at: last.created_at.clone(),
        })
    }

    pub fn key(&self) -> String {
        request_key(&self.comment_id, &self.body)
    }
}

/// What a running canvas writes of itself.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Studio {
    pub pid: u32,
    /// The process that started it, which is Claude's or one just below it.
    pub owner: u32,
    pub above: Option<u32>,
    pub session: String,
    /// Names this run.
    pub instance: String,
    /// In milliseconds.
    pub began: u64,
    /// The documents that Claude waits for requests in through a tool; `*` is all of them.
    pub awaiting: Vec<String>,
    pub open: Vec<String>,
    /// What people have asked in its pages.
    pub posted: Vec<Pending>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Claim {
    Taken,
    Held,
    /// The folder cannot be written, so nobody can hold it.
    Unrecorded,
}

/// Whether Claude waits through a tool for what is asked in a document.
pub fn is_awaited(awaiting: &[String], document: &str) -> bool {
    awaiting.iter().any(|other| other == "*" || other == document)
}

/// What a claim is filed under: the comment as it reads now, so an edited one is a new request.
pub fn request_key(comment: &str, body: &str) -> String {
    let hash = Sha256::digest(body.as_bytes());
    let hash: String = hash.iter().take(5).map(|byte| format!("{byte:02x}")).collect();
    format!("{comment}-{hash}")
}

pub struct Claims {
    /// The folder for what the canvas keeps while it runs.
    folder: PathBuf,
}

impl Claims {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }

    pub fn studios_folder(&self) -> PathBuf {
        self.folder.join("studios")
    }

    /// The canvases that run in this repository, one for each session of Claude.
    pub fn studios(&self) -> Vec<Studio> {
        let files = running(&self.studios_folder()).into_iter();
        let studios = files.filter_map(|file| Studio::deserialize(file).ok());
        studios.filter(|studio| !studio.instance.is_empty()).collect()
    }

    /// Whether a session waits to be woken for what is asked in a canvas.
    pub fn has_listener(&self, instance: &str) -> bool {
        let serves = |file: &Value| {
            file["serves"].as_array().is_some_and(|all| all.iter().any(|one| one == instance))
        };
        running(&self.folder.join("listeners")).iter().any(serves)
    }

    /// Why the hook does not wake the session of a canvas, if it said so.
    pub fn declined(&self, instance: &str) -> Option<&'static str> {
        let file = self.studios_folder().join(format!("{}.declined", file_name(instance)));
        let why = json_of(&file)?;
        ["once", "unknown"].into_iter().find(|known| why["why"] == *known)
    }

    fn path(&self, key: &str) -> PathBuf {
        self.folder.join("claims").join(format!("{}.json", file_name(key)))
    }

    fn held(&self, key: &str) -> Option<Value> {
        json_of(&self.path(key))
    }

    /// Whether the session of a canvas has a request. It can have slept longer than its file counts.
    pub fn holds(&self, key: &str, instance: &str) -> bool {
        self.held(key).is_some_and(|held| held["instance"] == instance)
    }

    /// Who has a request: a canvas that runs, or a session without one.
    pub fn holder(&self, key: &str, studios: &[Studio]) -> Option<String> {
        let held = self.held(key)?;
        let instance = held["instance"].as_str()?;
        let counts = if instance.starts_with(SESSION) {
            age(&self.path(key)).is_some_and(|age| age < SESSION_CLAIM)
        } else {
            studios.iter().any(|studio| studio.instance == instance)
        };
        counts.then(|| instance.into())
    }

    /// Whether Claude has read a request. One that Claude was woken for counts only once it is read,
    /// because that can fail.
    pub fn is_seen(&self, key: &str, studios: &[Studio]) -> bool {
        self.holder(key, studios).is_some()
            && self.held(key).is_none_or(|held| held["wake"] != true)
    }

    /// Whether Claude was just woken for a request, and has not read it yet.
    pub fn is_waking(&self, key: &str, instance: &str) -> bool {
        self.held(key).is_some_and(|held| held["instance"] == instance && held["wake"] == true)
            && age(&self.path(key)).is_some_and(|age| age < WAKE_GRACE)
    }

    /// Record that Claude has read a request that this canvas's session has.
    pub fn mark_seen(&self, key: &str, instance: &str) {
        let held = self.held(key);
        if held.is_some_and(|held| held["instance"] == instance && held["wake"] == true) {
            // Whole at once, so that nobody finds half of it. When it fails, the page goes on saying
            // that the request was sent.
            let _ = write_atomic(&self.path(key), claim_text(instance).as_bytes());
        }
    }

    /// Take a request, so that no two sessions answer it.
    pub fn claim(&self, key: &str, instance: &str) -> Claim {
        let path = self.path(key);
        let mark = format!("{:012x}", rand::random::<u64>() >> 16);
        let beside = |end: &str| PathBuf::from(format!("{}.{mark}.{end}", path.display()));
        let text = claim_text(instance);
        let temporary = beside("tmp");
        let folder = path.parent().unwrap_or(&self.folder);
        if fs::create_dir_all(folder).and_then(|()| fs::write(&temporary, &text)).is_err() {
            return Claim::Unrecorded;
        }
        let claim = self.link(&temporary, &path, &beside("old"), key, &text);
        let _ = fs::remove_file(&temporary);
        claim
    }

    fn link(&self, new: &Path, path: &Path, aside: &Path, key: &str, text: &str) -> Claim {
        for _ in 0..5 {
            // A link is there whole or not at all.
            match fs::hard_link(new, path) {
                Ok(()) => return Claim::Taken,
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(_) => return copy(path, text),
            }
            if self.holder(key, &self.studios()).is_some() {
                return Claim::Held;
            }
            // It is left from a session that has ended. Only one can move it away.
            if fs::rename(path, aside).is_err() {
                continue;
            }
            let moved = json_of(aside);
            let is_taken = moved.is_some_and(|moved| {
                self.studios().iter().any(|studio| moved["instance"] == *studio.instance)
            });
            if is_taken {
                // Another session took it over just before the move: give it back, unless someone has
                // claimed it again already.
                let _ = fs::hard_link(aside, path);
            }
            let _ = fs::remove_file(aside);
            if is_taken {
                return Claim::Held;
            }
        }
        Claim::Held
    }

    /// Take away what those left that have ended.
    pub fn prune(&self) {
        for path in files(&self.studios_folder()) {
            if json_of(&path).is_some_and(|file| !is_running(&file)) {
                let _ = fs::remove_file(path);
            }
        }
        let studios = self.studios();
        for path in files(&self.folder.join("claims")) {
            let Some(age) = age(&path) else { continue };
            let held = json_of(&path);
            let instance = held.as_ref().and_then(|held| held["instance"].as_str());
            let is_kept = match instance {
                Some(instance) if instance.starts_with(SESSION) => age < SESSION_CLAIM,
                _ if age < STALE => true,
                instance => studios.iter().any(|studio| Some(&*studio.instance) == instance),
            };
            if !is_kept {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn claim_text(instance: &str) -> String {
    format!("{}\n", json!({ "instance": instance }))
}

/// For a file system without hard links.
fn copy(path: &Path, text: &str) -> Claim {
    match File::create_new(path).and_then(|mut file| file.write_all(text.as_bytes())) {
        Ok(()) => Claim::Taken,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Claim::Held,
        Err(_) => Claim::Unrecorded,
    }
}

/// Show that whoever keeps a file still runs.
pub fn touch(path: &Path) {
    // When it is gone, its owner has ended.
    let _ = File::options()
        .append(true)
        .open(path)
        .and_then(|file| file.set_modified(SystemTime::now()));
}

fn is_running(file: &Value) -> bool {
    file["pid"]
        .as_u64()
        .and_then(|pid| u32::try_from(pid).ok())
        .is_some_and(|pid| pid > 0 && pid_alive(pid))
}

/// The files in a folder whose process runs and keeps them fresh.
fn running(folder: &Path) -> Vec<Value> {
    let files =
        files(folder).into_iter().filter(|path| path.extension().is_some_and(|end| end == "json"));
    let fresh = files.filter(|path| age(path).is_some_and(|age| age < STALE));
    fresh.filter_map(|path| json_of(&path)).filter(is_running).collect()
}

fn files(folder: &Path) -> Vec<PathBuf> {
    fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect()
}

fn json_of(path: &Path) -> Option<Value> {
    serde_json::from_str(&read(path).ok()??).ok()
}

/// How long ago a file was written, or `None` when it is gone.
fn age(path: &Path) -> Option<Duration> {
    let changed = fs::metadata(path).and_then(|file| file.modified()).ok()?;
    // A clock that was set back makes a file from the future, which is a fresh one.
    Some(changed.elapsed().unwrap_or_default())
}

fn file_name(name: &str) -> String {
    let is_plain = |char: char| char.is_ascii_alphanumeric() || matches!(char, '_' | '-');
    name.chars().map(|char| if is_plain(char) { char } else { '_' }).collect()
}
