//! What a line starts, when it is the first line of a block.

use super::scan::*;
use super::source::*;
use super::tree::Align;
use std::ops::Range;

pub const HTML_RAW: [&str; 4] = ["pre", "script", "style", "textarea"];

pub const HTML_BLOCKS: [&str; 62] = [
    "address",
    "article",
    "aside",
    "base",
    "basefont",
    "blockquote",
    "body",
    "caption",
    "center",
    "col",
    "colgroup",
    "dd",
    "details",
    "dialog",
    "dir",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "frame",
    "frameset",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "head",
    "header",
    "hr",
    "html",
    "iframe",
    "legend",
    "li",
    "link",
    "main",
    "menu",
    "menuitem",
    "nav",
    "noframes",
    "ol",
    "optgroup",
    "option",
    "p",
    "param",
    "search",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "title",
    "tr",
    "track",
    "ul",
];

/// Nothing but spaces and tabs up to the end of the line.
pub fn blank_after(codes: &[Code], from: usize) -> bool {
    is_end(peek(codes, all_spaces(codes, from)))
}

/// `***`, `- - -` and the like.
pub fn thematic_break(codes: &[Code], from: usize) -> bool {
    let marker = peek(codes, from);
    let mut size = 0;
    let mut at = from;
    loop {
        match peek(codes, at) {
            code if code == marker => size += 1,
            code if is_space(code) => {}
            code => return size > 2 && is_end(code),
        }
        at += 1;
    }
}

/// The line under a heading: its depth.
pub fn setext_underline(codes: &[Code], from: usize) -> Option<u8> {
    let marker = peek(codes, from);
    let depth = match marker {
        code if is(code, b'=') => 1,
        code if is(code, b'-') => 2,
        _ => return None,
    };
    blank_after(codes, from + run(codes, from, marker)).then_some(depth)
}

/// `# Heading`: its depth and where its text is.
pub fn atx_heading(codes: &[Code], from: usize, end: usize) -> Option<(u8, Range<usize>)> {
    let depth = run(codes, from, Code::from(b'#'));
    if depth == 0
        || depth > 6
        || !(is_space_or_eol(peek(codes, from + depth)) || from + depth == end)
    {
        return None;
    }
    // Runs of spaces, of `#`, and of anything else.
    let kind = |code: Code| if is_space(code) { 0 } else { 1 + u8::from(!is(code, b'#')) };
    let start = all_spaces(codes, from + depth).min(end);
    let mut runs: Vec<(u8, Range<usize>)> = Vec::new();
    for (at, code) in codes.iter().enumerate().take(end).skip(start) {
        match runs.last_mut() {
            Some((last, range)) if *last == kind(*code) => range.end = at + 1,
            _ => runs.push((kind(*code), at..at + 1)),
        }
    }
    if runs.last().is_some_and(|(kind, _)| *kind == 0) {
        runs.pop();
    }
    if runs.last().is_some_and(|(kind, _)| *kind == 1) {
        if runs.len() == 1 {
            runs.pop();
        } else if runs.len() > 2 && runs[runs.len() - 2].0 == 0 {
            runs.truncate(runs.len() - 2);
        }
    }
    let end = runs.last().map_or(start, |(_, range)| range.end);
    Some((u8::try_from(depth).unwrap_or(6), start..end))
}

/// The fence that opens code or math: its size, and where the language and the rest are.
pub struct Fence {
    pub size: usize,
    pub lang: Option<Range<usize>>,
    pub meta: Option<Range<usize>>,
}

pub fn code_fence(codes: &[Code], from: usize, end: usize) -> Option<Fence> {
    let marker = peek(codes, from);
    let size = run(codes, from, marker);
    let lang = all_spaces(codes, from + size).min(end);
    if size < 3 || (is(marker, b'`') && codes[lang..end].contains(&marker)) {
        return None;
    }
    if lang == end {
        return Some(Fence { size, lang: None, meta: None });
    }
    let space =
        codes[lang..end].iter().position(|code| is_space(*code)).map_or(end, |at| lang + at);
    let meta = all_spaces(codes, space).min(end);
    Some(Fence { size, lang: Some(lang..space), meta: (meta < end).then_some(meta..end) })
}

pub fn math_fence(codes: &[Code], from: usize, end: usize) -> Option<usize> {
    let marker = Code::from(b'$');
    let size = run(codes, from, marker);
    (size > 1 && !codes[from + size..end].contains(&marker)).then_some(size)
}

/// Whether a line closes a fence of `size` markers.
pub fn closes_fence(codes: &[Code], line: usize, marker: Code, size: usize) -> bool {
    let at = spaces(codes, line, 3);
    let markers = run(codes, at, marker);
    markers >= size && blank_after(codes, at + markers)
}

/// The start of a directive: its parts, and where they end.
pub struct DirectiveLine {
    pub size: usize,
    pub name: Range<usize>,
    pub label: Option<Range<usize>>,
    pub attributes: Option<Range<usize>>,
}

/// `:::name[label]{attributes}` or `::name[label]{attributes}`.
pub fn directive(codes: &[Code], from: usize) -> Option<DirectiveLine> {
    let size = run(codes, from, Code::from(b':'));
    if size < 2 {
        return None;
    }
    let start = from + size;
    let mut at = directive_name(codes, start)?;
    let name = start..at;
    let label = directive_label(codes, at, true).map(|(end, label)| {
        at = end;
        label
    });
    let attributes = directive_attributes(codes, at, true).map(|end| at..end);
    at = attributes.as_ref().map_or(at, |attributes| attributes.end);
    blank_after(codes, at).then_some(DirectiveLine { size, name, label, attributes })
}

/// The kind of HTML that a line starts, numbered as in CommonMark, and where to look for its end.
/// With `interrupt`, whether it can end a paragraph.
pub fn html(codes: &[Code], from: usize, interrupt: bool, lazy: bool) -> Option<(u8, usize)> {
    let mut at = from + 1;
    let code = peek(codes, at);
    if is(code, b'?') {
        return Some((3, at + 1));
    }
    if is(code, b'!') {
        at += 1;
        let starts = |text: &str| {
            text.bytes().enumerate().all(|(index, byte)| is(peek(codes, at + index), byte))
        };
        return if starts("--") {
            Some((2, at + 2))
        } else if starts("[CDATA[") {
            Some((5, at + 7))
        } else {
            is_alpha(peek(codes, at)).then_some((4, at + 1))
        };
    }
    let closing = is(code, b'/');
    at += usize::from(closing);
    if !is_alpha(peek(codes, at)) {
        return None;
    }
    let start = at;
    while is(peek(codes, at), b'-') || is_alphanumeric(peek(codes, at)) {
        at += 1;
    }
    let code = peek(codes, at);
    if !is_any(code, b"/>") && !is_end(code) && !is_space(code) {
        return None;
    }
    let slash = is(code, b'/');
    let name = serialize(&codes[start..at]).to_ascii_lowercase();
    if !slash && !closing && HTML_RAW.contains(&&*name) {
        return Some((1, at));
    }
    if HTML_BLOCKS.contains(&&*name) {
        return (!slash || is(peek(codes, at + 1), b'>')).then_some((6, at));
    }
    if interrupt && !lazy {
        return None;
    }
    let end = if closing { closing_tag_end(codes, at) } else { opening_tag_end(codes, at) }?;
    blank_after(codes, end).then_some((7, end))
}

fn closing_tag_end(codes: &[Code], at: usize) -> Option<usize> {
    let at = all_spaces(codes, at);
    is(peek(codes, at), b'>').then_some(at + 1)
}

/// The end of a complete tag on one line, from after its name.
fn opening_tag_end(codes: &[Code], mut at: usize) -> Option<usize> {
    let close = |at: usize| is(peek(codes, at), b'>').then_some(at + 1);
    loop {
        at = all_spaces(codes, at);
        let code = peek(codes, at);
        if is(code, b'/') {
            return close(at + 1);
        }
        if !is_any(code, b":_") && !is_alpha(code) {
            return close(at);
        }
        at += 1;
        while is_any(peek(codes, at), b"-.:_") || is_alphanumeric(peek(codes, at)) {
            at += 1;
        }
        at = all_spaces(codes, at);
        while is(peek(codes, at), b'=') {
            at = all_spaces(codes, at + 1);
            let first = peek(codes, at);
            if first == END || is_any(first, b"<=>`") {
                return None;
            }
            if is_any(first, b"\"'") {
                at += 1;
                while peek(codes, at) != first {
                    if is_end(peek(codes, at)) {
                        return None;
                    }
                    at += 1;
                }
                at += 1;
                if !is_any(peek(codes, at), b"/>") && !is_space(peek(codes, at)) {
                    return None;
                }
                break;
            }
            while !is_any(peek(codes, at), b"\"'/<=>`")
                && !is_space(peek(codes, at))
                && !is_end(peek(codes, at))
            {
                at += 1;
            }
            at = all_spaces(codes, at);
        }
    }
}

/// Whether HTML of `kind` ends on this line, from `at`. `opened` when `at` is right after the start
/// of a comment, an instruction or a declaration, which a `>` there closes.
pub fn html_closes(codes: &[Code], kind: u8, mut at: usize, opened: bool) -> bool {
    let mut closing = opened && matches!(kind, 2..=4);
    loop {
        let code = peek(codes, at);
        if is_end(code) {
            return false;
        }
        if closing {
            if is(code, b'>') {
                return true;
            }
            if kind == 2 && is(code, b'-') {
                at += 1;
                continue;
            }
            closing = false;
        }
        at += 1;
        let next = peek(codes, at);
        match kind {
            1 if is(code, b'<') && is(next, b'/') => {
                let start = at + 1;
                at = start;
                while at < start + 8 && is_alpha(peek(codes, at)) {
                    at += 1;
                }
                if is(peek(codes, at), b'>')
                    && HTML_RAW.contains(&&*serialize(&codes[start..at]).to_ascii_lowercase())
                {
                    return true;
                }
            }
            2 if is(code, b'-') && is(next, b'-') => {
                at += 1;
                closing = true;
            }
            3 if is(code, b'?') => closing = true,
            4 if is(code, b'>') => return true,
            5 if is(code, b']') && is(next, b']') => {
                at += 1;
                closing = true;
            }
            _ => {}
        }
    }
}

/// How many cells a line has, when it can be the first row of a table.
pub fn table_columns(codes: &[Code], line: usize) -> Option<usize> {
    let mut at = all_spaces(codes, line);
    let mut seen = !is(peek(codes, at), b'|');
    let mut parts = usize::from(seen);
    let mut size = 0;
    loop {
        let code = peek(codes, at);
        if code == EOL {
            return (parts > 1).then_some(size);
        } else if code == END {
            return None;
        } else if is_space(code) {
            at += 1;
            continue;
        }
        parts += 1;
        size += usize::from(seen);
        seen = is(code, b'|');
        at = if seen { at + 1 } else { cell_data(codes, at) };
    }
}

/// The end of a run of text in a cell.
fn cell_data(codes: &[Code], mut at: usize) -> usize {
    loop {
        let code = peek(codes, at);
        if is(code, b'|') || is_end(code) || is_space(code) {
            return at;
        }
        at += 1;
        if is(code, b'\\') && is_any(peek(codes, at), b"\\|") {
            at += 1;
        }
    }
}

/// The line under the first row of a table, which must have as many cells.
pub fn table_alignment(codes: &[Code], line: usize, columns: usize) -> Option<Vec<Option<Align>>> {
    let mut at = spaces(codes, line, 3);
    let mut align = Vec::new();
    let mut marked = false;
    loop {
        // Before a cell, or the `|` in front of it.
        if is(peek(codes, at), b'|') {
            marked = true;
            at = all_spaces(codes, at + 1);
        } else if !is_any(peek(codes, at), b"-:") {
            return None;
        }
        if !is_end(peek(codes, at)) {
            let left = is(peek(codes, at), b':');
            at += usize::from(left);
            let dashes = run(codes, at, Code::from(b'-'));
            if dashes == 0 {
                return None;
            }
            at += dashes;
            let right = is(peek(codes, at), b':');
            at = all_spaces(codes, at + usize::from(right));
            marked = marked || left || right;
            align.push(match (left, right) {
                (true, true) => Some(Align::Center),
                (true, false) => Some(Align::Left),
                (false, true) => Some(Align::Right),
                (false, false) => None,
            });
        }
        if is_end(peek(codes, at)) {
            return (marked && align.len() == columns).then_some(align);
        }
        if !is(peek(codes, at), b'|') {
            return None;
        }
    }
}

/// Where the text of each cell of a row is.
pub fn table_row(codes: &[Code], line: usize) -> Vec<Range<usize>> {
    let mut at = all_spaces(codes, line);
    if is(peek(codes, at), b'|') {
        at += 1;
    }
    let mut cells = Vec::new();
    loop {
        at = all_spaces(codes, at);
        let mut cell = at..at;
        while !is(peek(codes, at), b'|') && !is_end(peek(codes, at)) {
            at = cell_data(codes, at);
            cell.end = at;
            at = all_spaces(codes, at);
        }
        let last = is_end(peek(codes, at));
        if !last || !cell.is_empty() || cells.is_empty() {
            cells.push(cell);
        }
        if last {
            return cells;
        }
        at += 1;
    }
}
