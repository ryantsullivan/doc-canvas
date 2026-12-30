//! Text that is counted in UTF-16 code units, as the editor counts it.

use std::sync::Arc;

#[derive(Clone, Debug)]
pub struct Text {
    value: Arc<str>,
    size: usize,
}

impl Text {
    pub fn new(value: &str) -> Self {
        Self { value: value.into(), size: units(value) }
    }

    pub fn as_str(&self) -> &str {
        &self.value
    }

    pub fn size(&self) -> usize {
        self.size
    }

    /// The text between two offsets.
    pub fn slice(&self, from: usize, to: usize) -> &str {
        let (from, to) = (self.byte(from), self.byte(to));
        self.value.get(from..to).unwrap_or("")
    }

    /// An offset in the middle of a character, which no writer makes, is that of its start.
    fn byte(&self, offset: usize) -> usize {
        if self.size == self.value.len() {
            offset.min(self.size)
        } else {
            byte(&self.value, offset)
        }
    }
}

impl PartialEq for Text {
    fn eq(&self, other: &Self) -> bool {
        self.value == other.value
    }
}

/// The length of text in UTF-16 code units.
pub fn units(value: &str) -> usize {
    if value.is_ascii() { value.len() } else { value.chars().map(char::len_utf16).sum() }
}

/// Where the character at a UTF-16 offset starts in the text.
pub fn byte(value: &str, offset: usize) -> usize {
    let mut at = 0;
    for (index, char) in value.char_indices() {
        at += char.len_utf16();
        if at > offset {
            return index;
        }
    }
    value.len()
}
