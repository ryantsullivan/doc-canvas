//! The document of doc-canvas as the editor sees it: which nodes it can hold, positions in it, and
//! changes to it. This is a Rust version of the parts of `prosemirror-model` and
//! `prosemirror-transform` that doc-canvas uses (see `NOTICE.md`), so that a change made here gives
//! the same document as in the editor. `pnpm engine:parity` compares the two.
//!
//! Positions count UTF-16 code units, as the editor's do.

mod attrs;
mod content;
mod fit;
mod fragment;
mod mapping;
mod mark;
mod node;
mod resolve;
mod schema;
mod slice;
pub mod text;
mod transform;

pub use attrs::{Attrs, tidy};
pub use fragment::{Fragment, Visit};
pub use mapping::Mapping;
pub use mark::Mark;
pub use node::Node;
pub use resolve::Resolved;
pub use schema::{MarkType, NodeType, schema};
pub use slice::Slice;
pub use transform::Transform;

/// A change that the document cannot take.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error(String);

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    pub(crate) fn outside(at: usize) -> Self {
        Self(format!("Position {at} is not in the document."))
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}
