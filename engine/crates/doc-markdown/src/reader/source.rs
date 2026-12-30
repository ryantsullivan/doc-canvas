//! The source as `micromark` sees it: characters, with each tab widened to the next tab stop.

use super::punctuation::PUNCTUATION;
use crate::js;
use std::ops::Range;

/// A character, or one of the values below.
pub type Code = i32;

/// After the last character.
pub const END: Code = -100;
/// A line ending.
pub const EOL: Code = -4;
/// A tab.
pub const TAB: Code = -2;
/// A column that a tab takes up, other than its first.
pub const FILL: Code = -1;

/// `code` is the ASCII character `byte`.
pub fn is(code: Code, byte: u8) -> bool {
    code == Code::from(byte)
}

pub fn is_any(code: Code, bytes: &[u8]) -> bool {
    u8::try_from(code).is_ok_and(|code| bytes.contains(&code))
}

fn ascii(code: Code, test: fn(&u8) -> bool) -> bool {
    u8::try_from(code).is_ok_and(|code| test(&code))
}

pub fn is_alpha(code: Code) -> bool {
    ascii(code, u8::is_ascii_alphabetic)
}

pub fn is_alphanumeric(code: Code) -> bool {
    ascii(code, u8::is_ascii_alphanumeric)
}

pub fn is_digit(code: Code) -> bool {
    ascii(code, u8::is_ascii_digit)
}

pub fn is_ascii_punctuation(code: Code) -> bool {
    ascii(code, u8::is_ascii_punctuation)
}

/// Tabs and line endings are control characters too.
pub fn is_control(code: Code) -> bool {
    code != END && (code < 32 || code == 127)
}

pub fn is_space(code: Code) -> bool {
    matches!(code, TAB | FILL | 32)
}

pub fn is_space_or_eol(code: Code) -> bool {
    code == EOL || is_space(code)
}

pub fn is_end(code: Code) -> bool {
    matches!(code, EOL | END)
}

/// `\s` in JavaScript, other than a tab or a line ending, which have codes of their own.
pub fn is_unicode_space(code: Code) -> bool {
    to_char(code).is_some_and(js::is_space)
}

/// Punctuation or a symbol. Nothing beyond the basic plane is, since `micromark` looks at halves of
/// those characters.
pub fn is_punctuation(code: Code) -> bool {
    u16::try_from(code).is_ok_and(|code| {
        PUNCTUATION
            .binary_search_by(|(from, to)| {
                if *to < code {
                    std::cmp::Ordering::Less
                } else if *from > code {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Equal
                }
            })
            .is_ok()
    })
}

/// A space, punctuation or a symbol: what can be before an address in text.
pub fn is_space_or_punctuation(char: char) -> bool {
    js::is_space(char) || is_punctuation_char(char)
}

/// Punctuation or a symbol, in the basic plane.
pub fn is_punctuation_char(char: char) -> bool {
    is_punctuation(char as Code)
}

fn to_char(code: Code) -> Option<char> {
    u32::try_from(code).ok().and_then(char::from_u32)
}

/// The characters of a file, and where each is in bytes.
pub struct Source {
    pub codes: Vec<Code>,
    bytes: Vec<u32>,
    /// Where each line starts. A file that ends in a line ending has an empty line after it.
    pub lines: Vec<usize>,
}

impl Source {
    pub fn new(text: &str) -> Self {
        let mut codes = Vec::with_capacity(text.len() + 1);
        let mut bytes = Vec::with_capacity(text.len() + 1);
        let mut lines = vec![0];
        let mut column = 1_usize;
        let mut push = |code: Code, byte: usize| {
            codes.push(code);
            bytes.push(u32::try_from(byte).unwrap_or(u32::MAX));
            codes.len()
        };
        for (byte, char) in text.char_indices() {
            match char {
                '\u{FEFF}' if byte == 0 => {}
                '\n' => {
                    lines.push(push(EOL, byte));
                    column = 1;
                }
                '\t' => {
                    push(TAB, byte);
                    let stop = column.div_ceil(4) * 4;
                    for _ in column..stop {
                        push(FILL, byte + 1);
                    }
                    column = stop + 1;
                }
                '\0' => {
                    push(0xFFFD, byte);
                    column += 1;
                }
                _ => {
                    push(char as Code, byte);
                    column += char.len_utf16();
                }
            }
        }
        bytes.push(u32::try_from(text.len()).unwrap_or(u32::MAX));
        Self { codes, bytes, lines }
    }

    /// Where `index` is in bytes.
    pub fn byte(&self, index: usize) -> usize {
        self.bytes[index] as usize
    }
}

/// Pieces of the source read as one, such as the lines of a paragraph without the `>` before each.
pub struct Stream {
    pub codes: Vec<Code>,
    at: Vec<usize>,
}

impl Stream {
    pub fn new(source: &Source, pieces: &[Range<usize>]) -> Self {
        let size = pieces.iter().map(Range::len).sum();
        let mut codes = Vec::with_capacity(size);
        let mut at = Vec::with_capacity(size);
        for piece in pieces {
            codes.extend_from_slice(&source.codes[piece.clone()]);
            at.extend(piece.clone());
        }
        Self { codes, at }
    }

    /// Where the character at `index` is in the source.
    pub fn start(&self, index: usize) -> usize {
        self.at.get(index).copied().unwrap_or_else(|| self.end(index))
    }

    /// Where a part of the stream is in the source, line by line.
    pub fn pieces(&self, range: Range<usize>) -> Vec<Range<usize>> {
        let mut pieces: Vec<Range<usize>> = Vec::new();
        for at in &self.at[range] {
            match pieces.last_mut() {
                Some(piece) if piece.end == *at => piece.end += 1,
                _ => pieces.push(*at..at + 1),
            }
        }
        pieces
    }

    /// Where something that ends before `index` ends in the source.
    pub fn end(&self, index: usize) -> usize {
        index.checked_sub(1).and_then(|last| self.at.get(last)).map_or(0, |at| at + 1)
    }
}

pub fn peek(codes: &[Code], index: usize) -> Code {
    codes.get(index).copied().unwrap_or(END)
}

/// Add the character at `index` as it was written.
pub fn push_code(out: &mut String, codes: &[Code], index: usize) {
    match codes[index] {
        TAB => out.push('\t'),
        EOL => out.push('\n'),
        FILL => {
            // Part of a tab that is there too, or the rest of one that a container took part of.
            if codes[..index].iter().rev().find(|code| **code != FILL) != Some(&TAB) {
                out.push(' ');
            }
        }
        code => out.extend(to_char(code)),
    }
}

/// Characters as they were written.
pub fn serialize(codes: &[Code]) -> String {
    let mut out = String::with_capacity(codes.len());
    for index in 0..codes.len() {
        push_code(&mut out, codes, index);
    }
    out
}
