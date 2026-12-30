//! Parts that several constructs share. Each takes the characters and where to start, and gives where
//! the part ends, or `None` when it is not there.

use super::source::*;
use std::ops::Range;
use std::sync::LazyLock;

/// Spaces and tabs, at most `max` columns.
pub fn spaces(codes: &[Code], from: usize, max: usize) -> usize {
    from + codes[from.min(codes.len())..].iter().take(max).take_while(|c| is_space(**c)).count()
}

pub fn all_spaces(codes: &[Code], from: usize) -> usize {
    spaces(codes, from, usize::MAX)
}

/// Spaces, tabs and line endings.
pub fn whitespace(codes: &[Code], from: usize) -> usize {
    from + codes[from..].iter().take_while(|code| is_space_or_eol(**code)).count()
}

/// How many times `marker` is there.
pub fn run(codes: &[Code], from: usize, marker: Code) -> usize {
    codes[from..].iter().take_while(|code| **code == marker).count()
}

/// The address of a link, and where its text is. Without `<` and `>`, at most `limit` parentheses can
/// be open.
pub fn destination(codes: &[Code], from: usize, limit: usize) -> Option<(usize, Range<usize>)> {
    let mut at = from;
    if is(peek(codes, at), b'<') {
        at += 1;
        loop {
            match peek(codes, at) {
                code if is(code, b'>') => return Some((at + 1, from + 1..at)),
                code if is_end(code) || is(code, b'<') => return None,
                code if is(code, b'\\') && is_any(peek(codes, at + 1), b"<>\\") => at += 2,
                _ => at += 1,
            }
        }
    }
    let first = peek(codes, at);
    if first == END || is_any(first, b" )") || is_control(first) {
        return None;
    }
    let mut open = 0;
    loop {
        let code = peek(codes, at);
        if open == 0 && (code == END || is(code, b')') || is_space_or_eol(code)) {
            return Some((at, from..at));
        }
        if is(code, b'(') && open < limit {
            open += 1;
        } else if is(code, b')') {
            open -= 1;
        } else if code == END || is_any(code, b" (") || is_control(code) {
            return None;
        } else if is(code, b'\\') && is_any(peek(codes, at + 1), b"()\\") {
            at += 1;
        }
        at += 1;
    }
}

/// A title in quotes or parentheses. Empty quotes are no title.
pub fn title(codes: &[Code], from: usize) -> Option<(usize, Option<String>)> {
    let close = match peek(codes, from) {
        code if is_any(code, b"\"'") => code,
        code if is(code, b'(') => Code::from(b')'),
        _ => return None,
    };
    let mut at = from + 1;
    if peek(codes, at) == close {
        return Some((at + 1, None));
    }
    let mut value = String::new();
    let mut line = at;
    loop {
        let code = peek(codes, at);
        if code == END {
            return None;
        }
        if code == close || code == EOL {
            value.push_str(&decode(&codes[line..at]));
            if code == close {
                return Some((at + 1, Some(value)));
            }
            value.push('\n');
            at = all_spaces(codes, at + 1);
            line = at;
        } else {
            let next = peek(codes, at + 1);
            let escape = is(code, b'\\') && (next == close || is(next, b'\\'));
            at += if escape { 2 } else { 1 };
        }
    }
}

/// `[label]`, as in a definition or a reference.
pub fn label(codes: &[Code], from: usize) -> Option<usize> {
    if !is(peek(codes, from), b'[') {
        return None;
    }
    let mut at = from + 1;
    let mut size = 0;
    let mut seen = false;
    loop {
        let code = peek(codes, at);
        if size > 999 || code == END || is(code, b'[') || (is(code, b']') && !seen) {
            return None;
        }
        if is(code, b']') {
            return Some(at + 1);
        }
        if code == EOL {
            at += 1;
            continue;
        }
        loop {
            let code = peek(codes, at);
            if is_end(code) || is_any(code, b"[]") {
                break;
            }
            size += 1;
            if size > 1000 {
                break;
            }
            at += 1;
            seen = seen || !is_space(code);
            if is(code, b'\\') && is_any(peek(codes, at), b"[]\\") {
                at += 1;
                size += 1;
            }
        }
    }
}

/// `[^label]`: where the `]` is.
pub fn footnote_label(codes: &[Code], from: usize) -> Option<usize> {
    if !is(peek(codes, from), b'[') || !is(peek(codes, from + 1), b'^') {
        return None;
    }
    let first = from + 2;
    let mut at = first;
    let mut size = 0;
    loop {
        let code = peek(codes, at);
        if is(code, b']') && at > first && size <= 999 {
            return Some(at);
        }
        if size > 999 || code == END || is_any(code, b"[]") || is_space_or_eol(code) {
            return None;
        }
        at += 1;
        size += 1;
        if is(code, b'\\') && is_any(peek(codes, at), b"[]\\") {
            at += 1;
            size += 1;
        }
    }
}

/// A definition: `[label]: address "title"`. Gives where its label is too.
pub fn definition(codes: &[Code], from: usize) -> Option<(usize, Range<usize>)> {
    let end = label(codes, from)?;
    if !is(peek(codes, end), b':') {
        return None;
    }
    let identifier = from + 1..end - 1;
    let (after, _) = destination(codes, whitespace(codes, end + 1), usize::MAX)?;
    let before_title = whitespace(codes, after);
    if before_title > after
        && let Some((end, _)) = title(codes, before_title)
        && is_end(peek(codes, all_spaces(codes, end)))
    {
        return Some((all_spaces(codes, end), identifier));
    }
    let end = all_spaces(codes, after);
    is_end(peek(codes, end)).then_some((end, identifier))
}

/// The name of a directive.
pub fn directive_name(codes: &[Code], from: usize) -> Option<usize> {
    let ends = |code: Code, inside: &[u8]| {
        is_end(code) || is_unicode_space(code) || (is_punctuation(code) && !is_any(code, inside))
    };
    if ends(peek(codes, from), b"") {
        return None;
    }
    let mut at = from + 1;
    while !ends(peek(codes, at), b"-_") {
        at += 1;
    }
    (!is_any(codes[at - 1], b"-_")).then_some(at)
}

/// `[label]` of a directive, which is text: where each line of it is.
pub fn directive_label(
    codes: &[Code],
    from: usize,
    one_line: bool,
) -> Option<(usize, Range<usize>)> {
    if !is(peek(codes, from), b'[') {
        return None;
    }
    let mut at = from + 1;
    let mut open = 0;
    let mut size = 0;
    loop {
        let code = peek(codes, at);
        if is(code, b']') && open == 0 {
            return Some((at + 1, from + 1..at));
        }
        if code == END || size > 999 || (code == EOL && one_line) {
            return None;
        }
        if is(code, b'[') {
            open += 1;
            if open > 32 {
                return None;
            }
        } else if is(code, b']') {
            open -= 1;
        }
        at += 1;
        if is(code, b'\\') && is_any(peek(codes, at), b"[]\\") {
            at += 1;
            size += 1;
        }
    }
}

/// `{#id .class key=value}` of a directive.
pub fn directive_attributes(codes: &[Code], from: usize, one_line: bool) -> Option<usize> {
    if !is(peek(codes, from), b'{') {
        return None;
    }
    let skip = |at| if one_line { all_spaces(codes, at) } else { whitespace(codes, at) };
    let name_ends = |code: Code, inside: &[u8]| {
        is_end(code) || is_unicode_space(code) || (is_punctuation(code) && !is_any(code, inside))
    };
    let close = |at: usize| is(peek(codes, at), b'}').then_some(at + 1);
    let mut at = from + 1;
    loop {
        at = skip(at);
        let code = peek(codes, at);
        if is_any(code, b"#.") {
            at += 1;
            let first = peek(codes, at);
            if first == END || is_any(first, b"\"#'.<=>`}") || is_space_or_eol(first) {
                return None;
            }
            loop {
                let code = peek(codes, at);
                if code == END || is_any(code, b"\"'<=>`") {
                    return None;
                }
                if is_any(code, b"#.}") || is_space_or_eol(code) {
                    break;
                }
                at += 1;
            }
            continue;
        }
        if name_ends(code, b"-_") {
            return close(at);
        }
        at += 1;
        while !name_ends(peek(codes, at), b"-.:_") {
            at += 1;
        }
        at = skip(at);
        if !is(peek(codes, at), b'=') {
            continue;
        }
        at = skip(at + 1);
        let first = peek(codes, at);
        if first == END || is_any(first, b"<=>`}") || first == EOL {
            return None;
        }
        if is_any(first, b"\"'") {
            at += 1;
            loop {
                let code = peek(codes, at);
                at += 1;
                if code == first {
                    break;
                }
                if code == END || (code == EOL && one_line) {
                    return None;
                }
            }
            if !is(peek(codes, at), b'}') && !is_space_or_eol(peek(codes, at)) {
                return None;
            }
            continue;
        }
        loop {
            let code = peek(codes, at);
            if code == END || is_any(code, b"\"'<=>`") {
                return None;
            }
            if is(code, b'}') || is_space_or_eol(code) {
                break;
            }
            at += 1;
        }
    }
}

/// `&name;`, `&#10;` or `&#xA;`: where it ends, and what it stands for.
pub fn character_reference(codes: &[Code], from: usize) -> Option<(usize, String)> {
    if !is(peek(codes, from), b'&') {
        return None;
    }
    let (start, max, test): (usize, usize, fn(Code) -> bool) = if !is(peek(codes, from + 1), b'#') {
        (from + 1, 31, is_alphanumeric)
    } else if is_any(peek(codes, from + 2), b"xX") {
        (from + 3, 6, |code| u8::try_from(code).is_ok_and(|code| code.is_ascii_hexdigit()))
    } else {
        (from + 2, 7, is_digit)
    };
    let end = start + codes[start.min(codes.len())..].iter().take_while(|c| test(**c)).count();
    if end == start || end - start > max || !is(peek(codes, end), b';') {
        return None;
    }
    let value = serialize(&codes[start..end]);
    let decoded = match start - from {
        1 => decode_named(&value)?.into(),
        kind => decode_number(&value, if kind == 3 { 16 } else { 10 }).to_string(),
    };
    Some((end + 1, decoded))
}

fn decode_number(digits: &str, radix: u32) -> char {
    u32::from_str_radix(digits, radix)
        .ok()
        .filter(|code| {
            !matches!(code, 0..=8 | 11 | 14..=31 | 127..=159 | 0xFDD0..=0xFDEF)
                && code & 0xFFFE != 0xFFFE
        })
        .and_then(char::from_u32)
        .unwrap_or(char::REPLACEMENT_CHARACTER)
}

/// The characters that have a name in HTML, in the order of the names.
static ENTITIES: LazyLock<Vec<(&str, String)>> = LazyLock::new(|| {
    let decode = |code| u32::from_str_radix(code, 16).ok().and_then(char::from_u32);
    include_str!("entities.txt")
        .lines()
        .filter_map(|line| line.split_once(' '))
        .map(|(name, codes)| (name, codes.split(' ').filter_map(decode).collect()))
        .collect()
});

/// The characters that `name` stands for in HTML.
pub fn decode_named(name: &str) -> Option<&'static str> {
    let index = ENTITIES.binary_search_by_key(&name, |(name, _)| name).ok()?;
    Some(&ENTITIES[index].1)
}

/// Text in which only escapes and character references count, such as an address or a title.
pub fn decode(codes: &[Code]) -> String {
    let mut out = String::with_capacity(codes.len());
    let mut at = 0;
    while at < codes.len() {
        if is(codes[at], b'\\') && is_ascii_punctuation(peek(codes, at + 1)) {
            push_code(&mut out, codes, at + 1);
            at += 2;
        } else if let Some((end, value)) = character_reference(codes, at) {
            out.push_str(&value);
            at = end;
        } else {
            push_code(&mut out, codes, at);
            at += 1;
        }
    }
    out
}
