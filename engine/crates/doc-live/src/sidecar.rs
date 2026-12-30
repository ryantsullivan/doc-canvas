//! The files next to a document, in `<name>.canvas/`: comments and suggestions. Their fields are in
//! the order in which both versions write them.

use crate::anchor::Anchor;
use canvas_engine::ai::{AI, asks_ai};
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthorKind {
    Claude,
    Disk,
    /// Also what a file that someone wrote by hand calls something else.
    #[default]
    #[serde(other)]
    Person,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Author {
    pub kind: AuthorKind,
    pub name: String,
}

/// Whether this is what people see Claude called, now or in files from before.
pub fn is_claudes_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("ai") || name.eq_ignore_ascii_case("claude")
}

impl Author {
    pub fn claude() -> Self {
        Self { kind: AuthorKind::Claude, name: AI.into() }
    }

    /// The name to tell Claude, which knows itself by its own.
    pub fn told(&self) -> &str {
        if self.kind == AuthorKind::Claude { "Claude" } else { &self.name }
    }

    /// How marks name an author: `claude` for Claude, and otherwise the name.
    pub fn key(&self) -> &str {
        if self.kind == AuthorKind::Claude { "claude" } else { &self.name }
    }
}

/// What the live document knows of a suggestion, by the id that its marks have.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub id: String,
    pub author: Author,
    pub reason: String,
    pub created_at: String,
}

/// One open suggestion: `suggestions/<id>.json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionFile {
    #[serde(flatten)]
    pub suggestion: Suggestion,
    /// One for each separate change.
    #[serde(default)]
    pub parts: Vec<SuggestionPart>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SuggestionPart {
    /// Where it is in the original text. Its quote is the text to delete.
    pub anchor: Anchor,
    /// Markdown to insert at the end of the anchor; empty when there is only a deletion.
    #[serde(default)]
    pub insert: String,
    /// `insert` is whole blocks, which go after the block that has the end of the anchor.
    #[serde(default, skip_serializing_if = "is_false")]
    pub blocks: bool,
    /// The type of the node that the blocks go in, such as a list. The Markdown is written in one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    /// The blocks go before the block that has the anchor.
    #[serde(default, skip_serializing_if = "is_false")]
    pub before: bool,
}

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CommentStatus {
    Open,
    Resolved,
}

/// One comment: `comments/<id>.json`. The first of a thread has where the thread is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    /// The id of the first comment of the thread.
    pub thread_id: String,
    /// A file that someone wrote by hand can lack this and what follows.
    #[serde(default)]
    pub author: Author,
    /// Markdown.
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<CommentStatus>,
    /// It asks Claude.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_claude: Option<bool>,
}

/// A thread as the live document has it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Thread {
    pub id: String,
    pub anchor: Anchor,
    pub status: CommentStatus,
    /// The oldest first.
    pub comments: Vec<Comment>,
}

/// Whether a thread waits for Claude: it is open, a person wrote last, and it is for Claude, because
/// its first or last comment asks Claude or Claude has already written in it.
pub fn needs_claude(thread: &Thread) -> bool {
    let is_claude = |comment: &Comment| comment.author.kind == AuthorKind::Claude;
    let asks = |comment: &Comment| comment.to_claude == Some(true) || asks_ai(&comment.body);
    let (Some(first), Some(last)) = (thread.comments.first(), thread.comments.last()) else {
        return false;
    };
    thread.status == CommentStatus::Open
        && !is_claude(last)
        // One that is still being written has no text.
        && !last.body.trim().is_empty()
        && (asks(last) || asks(first) || thread.comments.iter().any(is_claude))
}

/// An id for a side file that sorts by time: `c` for a comment, `s` for a suggestion, `d` for a
/// decision.
pub fn new_id(prefix: char) -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let mut id = base36(now.as_millis() as u64, 9);
    let mut random = rand::rng();
    id.extend((0..6).map(|_| digit(random.random_range(0..36))));
    format!("{prefix}_{id}")
}

fn digit(value: u64) -> char {
    char::from_digit(value as u32, 36).unwrap_or('0')
}

/// A number in base 36, with zeros before it up to a width.
pub(crate) fn base36(mut value: u64, width: usize) -> String {
    let mut digits = Vec::new();
    while value > 0 || digits.len() < width {
        digits.push(digit(value % 36));
        value /= 36;
    }
    digits.iter().rev().collect()
}
