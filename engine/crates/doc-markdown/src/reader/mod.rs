//! Reads Markdown the way the editor's JavaScript version does. This is a port of the parts of
//! `micromark`, its extensions and `mdast-util-from-markdown` that the editor uses (see
//! `NOTICE.md`), written for whole files: a file is read line by line into blocks, then the text of
//! the blocks is read.

mod build;
mod document;
mod flow;
mod line;
mod punctuation;
mod scan;
mod source;
mod text;
pub mod tree;

pub use line::{HTML_BLOCKS, HTML_RAW};
pub use scan::decode_named;
pub use source::{is_punctuation_char as is_punctuation, is_space_or_punctuation};

use crate::nesting::Nesting;
use source::{Code, serialize};
use std::collections::HashSet;
use std::rc::Rc;

/// What links and footnotes can refer to, and how deep the reader is.
struct Definitions {
    nesting: Rc<Nesting>,
    links: HashSet<String>,
    footnotes: HashSet<String>,
}

/// What identifies a definition or a footnote, whatever its case and spacing.
fn normalize_identifier(codes: &[Code]) -> String {
    let value = serialize(codes);
    let mut words = String::with_capacity(value.len());
    let mut space = false;
    for char in value.trim_matches(['\t', '\n', '\r', ' ']).chars() {
        let is_space = matches!(char, '\t' | '\n' | '\r' | ' ');
        if !is_space {
            words.push(char);
        } else if !space {
            words.push(' ');
        }
        space = is_space;
    }
    words.to_lowercase().to_uppercase()
}

/// Read Markdown whose line endings are all `\n`.
pub fn read(text: &str, nesting: &Rc<Nesting>) -> Vec<tree::Node> {
    let source = source::Source::new(text);
    build::build(&source, nesting)
}
