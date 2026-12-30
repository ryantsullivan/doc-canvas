//! Markdown to the document the editor uses, and back.
//!
//! This is the Rust version of `packages/core/src/markdown`, which the page uses, and it must give the same
//! result for the same input: `pnpm engine:parity` compares them. `Preserver` is only here.

mod attributes;
mod autolinks;
mod entities;
mod js;
mod nesting;
mod node;
mod parse;
mod preserve;
mod reader;
mod serialize;
mod sized_image;
mod writer;

pub use js::{is_space, trim};
pub use nesting::TooDeep;
pub use node::{Attrs, Mark, Node};
pub use parse::{CALLOUT_KINDS, Parsed, normalise, parse};
pub use preserve::Preserver;
pub use serialize::{Suggestions, serialize};
