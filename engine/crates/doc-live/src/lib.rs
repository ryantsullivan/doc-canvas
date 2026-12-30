//! What doc-canvas does with an open document: suggestions and comments and their side files, the
//! edits behind Claude's tools, and changes that come from the disk. What the page
//! does too gives the same results as `packages/core`: change both together, and run `pnpm engine:parity`.

mod anchor;
mod any;
mod block_ids;
mod conflict;
mod diff;
mod edits;
mod live;
mod merge;
mod passages;
mod places;
mod reshape;
mod sidecar;
mod suggest;
mod threads;
pub mod time;
mod tracking;
mod tree;

pub use anchor::{Anchor, AnchorPart, TextIndex, find_anchor, make_anchor};
pub use block_ids::{assign_block_ids, find_block, new_block_id};
pub use conflict::{Choice, Hunk, Part, parse_conflicts, resolve_conflicts, with_ours};
pub use diff::{Prefer, hunks, matches, matches_from_ends, same_ends};
pub use edits::{
    Range, Revised, Reworded, anchor_of, atom_preview, blocks_from_markdown, find_blocks,
    find_quote, inline_for, inline_from_markdown, move_blocks, replace_blocks, replace_inline,
    revisable, reword, with_formats_of, with_ids_of, without_block_ids,
};
pub use live::{
    Edit, Fault, Live, ReviewState, Shared, conflict_rev, has_conflicts, is_empty, json_text,
    origin, write_file,
};
pub use merge::{Merged, merge_from_disk};
pub use passages::{changed_passages, passage_title};
pub use reshape::{Drafted, Piece, Reshaped, plan_draft, reshape};
pub use sidecar::{
    Author, AuthorKind, Comment, CommentStatus, Suggestion, SuggestionFile, SuggestionPart, Thread,
    is_claudes_name, needs_claude, new_id,
};
pub use suggest::{
    Kind, SuggestionRange, Summary, accept_suggestion, list_suggestions, reject_suggestion,
    settle_all, suggest_delete, suggest_insert_blocks, suggest_replace, suggestion_ranges,
};
pub use threads::{assemble_threads, thread_id};
pub use tracking::{
    Restored, Where, comment_anchors, extract_suggestions, insert_blocks_at, parse_blocks, restore,
    to_original,
};
pub use tree::Tree;

/// Why something could not be done.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// A mistake in a call that Claude can fix, in words for Claude.
    Call(String),
    /// The document cannot take the change.
    Model(doc_model::Error),
    /// Markdown that nests too deeply.
    TooDeep,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub(crate) fn call<T>(message: impl Into<String>) -> Result<T> {
        Err(Self::Call(message.into()))
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::Call(message) => f.write_str(message),
            Self::Model(error) => error.fmt(f),
            Self::TooDeep => doc_markdown::TooDeep.fmt(f),
        }
    }
}

impl std::error::Error for Error {}

impl From<doc_model::Error> for Error {
    fn from(error: doc_model::Error) -> Self {
        Self::Model(error)
    }
}

impl From<doc_markdown::TooDeep> for Error {
    fn from(_: doc_markdown::TooDeep) -> Self {
        Self::TooDeep
    }
}
