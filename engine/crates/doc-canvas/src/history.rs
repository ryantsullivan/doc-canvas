//! The versions of a document: the commits that changed it, which are only read, and the snapshots that
//! the canvas keeps in its own folder, so that people can go back an hour even when nothing was
//! committed.

use crate::workspace::{Workspace, entries, read};
use doc_live::{SuggestionFile, json_text, time, write_file};
use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{fs, io};

/// Snapshots of one document. The oldest go first.
const KEPT: usize = 50;
/// Between snapshots that nobody asked for.
const INTERVAL: Duration = Duration::from_secs(5 * 60);
const LISTED: usize = 50;
const GIT_LIMIT: Duration = Duration::from_secs(10);
const MAX_GIT_OUTPUT: usize = 32 * 1024 * 1024;
/// How long the time in the name of a snapshot is, such as `20260102T030405678Z`.
const STAMP: usize = 19;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Opened,
    Autosave,
    Restore,
}

impl Reason {
    fn name(self) -> &'static str {
        match self {
            Self::Opened => "opened",
            Self::Autosave => "autosave",
            Self::Restore => "restore",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Version {
    /// `git:<commit>:<path in that commit>` or `snap:<name of the file>`.
    pub id: String,
    pub kind: &'static str,
    pub date: String,
    pub author: String,
    pub message: String,
}

pub struct History {
    workspace: Workspace,
    /// The last snapshot of each document.
    last: Mutex<HashMap<String, Snapshot>>,
}

#[derive(Clone)]
struct Snapshot {
    name: String,
    text: String,
    /// The file with the suggestions that were open. Empty when there were none.
    open: String,
}

impl Snapshot {
    /// Whether it is so new that no other is due.
    fn is_fresh(&self) -> bool {
        let due = SystemTime::now().checked_sub(INTERVAL).unwrap_or(UNIX_EPOCH);
        self.name[..STAMP] > *stamp(due)
    }
}

fn stamp(time: SystemTime) -> String {
    time::format(time).replace(['-', ':', '.'], "")
}

/// Whether a file is a snapshot: a time, and a reason for all but very old ones.
fn is_snapshot(name: &str) -> bool {
    let Some((stamp, reason)) =
        name.strip_suffix(".md").and_then(|name| name.split_at_checked(STAMP))
    else {
        return false;
    };
    let is_time = stamp.bytes().enumerate().all(|(at, byte)| match at {
        8 => byte == b'T',
        18 => byte == b'Z',
        _ => byte.is_ascii_digit(),
    });
    let is_reason = |reason: &str| {
        !reason.is_empty() && reason.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'-'))
    };
    is_time && (reason.is_empty() || reason.strip_prefix('-').is_some_and(is_reason))
}

/// The file beside a snapshot with the suggestions that were open in it.
fn suggestions_of(name: &str) -> String {
    format!("{}.json", name.trim_end_matches(".md"))
}

fn version_of(name: &str) -> Version {
    let (s, rest) = name.split_at(STAMP);
    let message = match rest.trim_start_matches('-').trim_end_matches(".md") {
        "opened" => "When the document was opened",
        "autosave" => "Autosaved while editing",
        "restore" => "Before restoring a version",
        "conflict" => "Before resolving a git conflict",
        _ => "Snapshot",
    };
    let date = [&s[..4], "-", &s[4..6], "-", &s[6..11], ":", &s[11..13], ":", &s[13..15]].concat();
    Version {
        id: format!("snap:{name}"),
        kind: "snapshot",
        date: format!("{date}.{}Z", &s[15..18]),
        author: "doc-canvas".into(),
        message: message.into(),
    }
}

impl History {
    pub fn new(workspace: Workspace) -> Self {
        Self { workspace, last: Mutex::default() }
    }

    fn folder(&self, document: &str) -> PathBuf {
        self.workspace.state_dir().join("history").join(encode(document))
    }

    fn snapshots(&self, document: &str) -> Vec<String> {
        let names = entries(&self.folder(document)).into_iter().map(|(name, _)| name);
        names.filter(|name| is_snapshot(name)).collect()
    }

    /// Whether to keep a snapshot of a document that is saved now.
    pub fn is_due(&self, document: &str) -> bool {
        !self.last.lock().unwrap().get(document).is_some_and(Snapshot::is_fresh)
    }

    /// Keep a text, unless the last snapshot has it, and give the snapshot that has it. One that nobody
    /// asked for is only made when it is due. `suggestions` are those that were open, which are not in the
    /// Markdown.
    pub fn keep(
        &self,
        document: &str,
        text: &str,
        reason: Reason,
        suggestions: &[SuggestionFile],
    ) -> io::Result<Option<Version>> {
        let open =
            if suggestions.is_empty() { String::new() } else { json_text(&json!(suggestions)) };
        let mut last = self.last.lock().unwrap();
        let folder = self.folder(document);
        if !last.contains_key(document)
            && let Some(name) = self.snapshots(document).pop()
            && let Some(text) = read(&folder.join(&name))?
        {
            let open = read(&folder.join(suggestions_of(&name)))?.unwrap_or_default();
            last.insert(document.into(), Snapshot { name, text, open });
        }
        let is_autosave = reason == Reason::Autosave;
        match last.get(document) {
            Some(snapshot) if snapshot.text == text && (is_autosave || snapshot.open == open) => {
                return Ok((!is_autosave).then(|| version_of(&snapshot.name)));
            }
            Some(snapshot) if is_autosave && snapshot.is_fresh() => return Ok(None),
            _ => {}
        }
        let name = format!("{}-{}.md", stamp(SystemTime::now()), reason.name());
        if !open.is_empty() {
            write_file(&folder.join(suggestions_of(&name)), &open)?;
        }
        write_file(&folder.join(&name), text)?;
        let version = version_of(&name);
        last.insert(document.into(), Snapshot { name, text: text.into(), open });
        let names = self.snapshots(document);
        for name in &names[..names.len().saturating_sub(KEPT)] {
            let _ = fs::remove_file(folder.join(name));
            let _ = fs::remove_file(folder.join(suggestions_of(name)));
        }
        Ok(Some(version))
    }

    /// The versions of a document, the newest first.
    pub async fn list(&self, document: &str) -> Vec<Version> {
        let mut versions: Vec<_> =
            self.snapshots(document).iter().map(|name| version_of(name)).collect();
        versions.extend(self.commits(document, LISTED).await);
        versions.sort_by(|a, b| b.date.cmp(&a.date));
        versions.truncate(LISTED);
        versions
    }

    /// The commits that changed a document, also under names that it had before.
    async fn commits(&self, document: &str, limit: usize) -> Vec<Version> {
        // Git gives paths from the top of the repository, which can be above the folder of the canvas.
        let prefix = self.git(&["rev-parse", "--show-prefix"]).await.unwrap_or_default();
        let limit = format!("-n{limit}");
        let args = [
            "log",
            "--follow",
            // No path is quoted then.
            "-z",
            &limit,
            "--format=%x1e%H%x1f%an%x1f%at%x1f%s",
            "--name-status",
            "--",
            document,
        ];
        let log = self.git(&args).await.unwrap_or_default();
        let mut is_other = false;
        let version = |record: &str| {
            // Git follows a file that was made like another one into that other one, which has its own
            // versions.
            if is_other {
                return None;
            }
            let (about, names) = record.split_once('\0').unwrap_or((record, ""));
            let mut about = about.split('\x1f');
            let commit = about.next().filter(|commit| is_commit(commit))?;
            let author = about.next()?;
            let seconds = about.next()?.parse().ok()?;
            let message = about.next().unwrap_or_default();
            // A merge names no files. The document had the name that it has now.
            let mut names = names.split('\0');
            is_other = names.next().is_some_and(|status| status.trim().starts_with('C'));
            let path = names.rfind(|name| !name.is_empty()).map(str::to_owned);
            let path = path.unwrap_or_else(|| format!("{}{document}", prefix.trim()));
            Some(Version {
                id: format!("git:{commit}:{path}"),
                kind: "git",
                date: time::format(UNIX_EPOCH + Duration::from_secs(seconds)),
                author: author.into(),
                message: message.into(),
            })
        };
        log.split('\x1e').skip(1).filter_map(version).collect()
    }

    /// The text of a version. Only of one that this document has, so that an id cannot name any other
    /// file in git.
    pub async fn read(&self, document: &str, id: &str) -> Option<String> {
        if let Some(name) = id.strip_prefix("snap:") {
            let file = self.folder(document).join(name);
            return if is_snapshot(name) { read(&file).ok()? } else { None };
        }
        let place = id.strip_prefix("git:")?;
        let commits = self.commits(document, 500).await;
        commits.iter().find(|version| version.id == id)?;
        self.git(&["show", place]).await
    }

    /// The suggestions that were open in a snapshot.
    pub fn suggestions(&self, document: &str, id: &str) -> Vec<SuggestionFile> {
        let name = id.strip_prefix("snap:").filter(|name| is_snapshot(name));
        let open =
            name.and_then(|name| read(&self.folder(document).join(suggestions_of(name))).ok()?);
        open.and_then(|open| serde_json::from_str(&open).ok()).unwrap_or_default()
    }

    /// The name that git puts on this person's commits.
    pub async fn person(&self) -> Option<String> {
        let name = self.git(&["config", "user.name"]).await?;
        Some(name.trim().to_owned()).filter(|name| !name.is_empty())
    }

    /// Run git, which changes nothing here. `None` when it is not there, or fails.
    async fn git(&self, args: &[&str]) -> Option<String> {
        let mut git = tokio::process::Command::new("git");
        // Without a window of its own, which would show for a moment.
        #[cfg(windows)]
        git.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        let output = git
            .args(["-c", "core.quotepath=off"])
            .args(args)
            .current_dir(self.workspace.root())
            .env("GIT_OPTIONAL_LOCKS", "0")
            // A document such as `*.md` names one file, and never a pattern.
            .env("GIT_LITERAL_PATHSPECS", "1")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output();
        let output = tokio::time::timeout(GIT_LIMIT, output).await.ok()?.ok()?;
        let is_good = output.status.success() && output.stdout.len() <= MAX_GIT_OUTPUT;
        is_good.then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

fn is_commit(text: &str) -> bool {
    (7..=64).contains(&text.len())
        && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// A path as one name, as `encodeURIComponent` in JavaScript makes it.
pub fn encode(path: &str) -> String {
    let mut name = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            name.push(byte.into());
        } else {
            name.push_str(&format!("%{byte:02X}"));
        }
    }
    name
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snapshot_names_its_time_and_reason() {
        let version = version_of("20260102T030405678Z-autosave.md");
        assert_eq!(version.date, "2026-01-02T03:04:05.678Z");
        assert_eq!(version.message, "Autosaved while editing");
        assert!(is_snapshot("20260102T030405678Z.md"));
        for name in ["", "x.md", "20260102T030405678Z-../a.md", "20260102T030405678Z-a.txt"] {
            assert!(!is_snapshot(name), "{name}");
        }
        let now = SystemTime::now();
        assert!(is_snapshot(&format!("{}-opened.md", stamp(now))));
    }

    #[test]
    fn a_path_is_one_name() {
        assert_eq!(encode("docs/a b (é).md"), "docs%2Fa%20b%20(%C3%A9).md");
    }
}
