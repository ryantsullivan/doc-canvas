//! Text to nodes: links, emphasis, code and the like. It follows the `text` part of `micromark`.

use super::scan::*;
use super::source::*;
use super::tree::{self, DirectiveKind, Node, Span};
use super::{Definitions, normalize_identifier};
use crate::nesting::Nesting;
use std::ops::Range;

/// Where the text is.
#[derive(Clone, Copy, Default)]
pub struct Place {
    /// At the start of a list item, where a task's check box can be.
    pub task: bool,
    /// In a table, where `\|` in code is a `|`.
    pub table: bool,
    /// In the label of a directive, whose last spaces count.
    pub label: bool,
}

/// A part of the text, by its place in the stream.
struct Piece {
    kind: PieceKind,
    start: usize,
    end: usize,
}

enum PieceKind {
    Data,
    LineEnding,
    Escape,
    /// What a character reference stands for.
    Reference(String),
    Node(Node),
    /// Markers that may open or close emphasis.
    Sequence {
        marker: Code,
        opens: bool,
        closes: bool,
    },
    /// `[` or `![`.
    LabelStart(LabelStart),
    /// With how deep it is.
    Group(Group, Vec<Piece>, usize),
}

#[derive(Clone, Copy)]
struct LabelStart {
    image: bool,
    /// A `]` was found for it, but it is no link.
    balanced: bool,
    /// There is a link in it, so it cannot be one.
    inactive: bool,
}

impl PieceKind {
    fn group(group: Group, mut inside: Vec<Piece>, nesting: &Nesting) -> Self {
        let depth = |piece: &Piece| {
            if let PieceKind::Group(_, _, depth) = piece.kind { depth } else { 0 }
        };
        let mut depth = 1 + inside.iter().map(depth).max().unwrap_or(0);
        if !nesting.allows(depth) {
            inside.clear();
            depth = 1;
        }
        PieceKind::Group(group, inside, depth)
    }
}

enum Group {
    Emphasis,
    Strong,
    Delete,
    Link { image: bool, resource: Option<Resource> },
}

/// `(address "title")`.
#[derive(Default)]
struct Resource {
    url: String,
    title: Option<String>,
}

/// What a scan to the end of the text did not find, so as not to look again.
#[derive(Default)]
struct Missing {
    comment: bool,
    cdata: bool,
    instruction: bool,
    declaration: bool,
}

struct Reader<'a> {
    source: &'a Source,
    stream: Stream,
    definitions: &'a Definitions,
    place: Place,
    pieces: Vec<Piece>,
    /// Which pieces are label starts that may still be a link.
    labels: Vec<usize>,
    missing: Missing,
    /// The first kind of emphasis that is seen is matched first.
    delete_first: Option<bool>,
    checked: Option<bool>,
}

/// Read text; gives whether a check box at its start is checked, when there is one.
pub fn text(
    source: &Source,
    definitions: &Definitions,
    lines: &[Range<usize>],
    place: Place,
) -> (Vec<Node>, Option<bool>) {
    let mut reader = Reader {
        source,
        stream: Stream::new(source, lines),
        definitions,
        place,
        pieces: Vec::new(),
        labels: Vec::new(),
        missing: Missing::default(),
        delete_first: None,
        checked: None,
    };
    reader.read();
    let mut pieces = std::mem::take(&mut reader.pieces);
    let nesting = &*definitions.nesting;
    if reader.delete_first == Some(true) {
        match_inside(&mut pieces, nesting);
    } else {
        match_emphasis(&mut pieces, true, nesting);
        match_delete(&mut pieces, nesting);
    }
    (reader.nodes(pieces, !place.label), reader.checked)
}

/// Nothing, a space or a line ending; otherwise punctuation; otherwise something else.
#[derive(Clone, Copy, PartialEq)]
enum Class {
    Space,
    Punctuation,
    Other,
}

fn classify(code: Code) -> Class {
    if code == END || is_space_or_eol(code) || is_unicode_space(code) {
        Class::Space
    } else if is_punctuation(code) {
        Class::Punctuation
    } else {
        Class::Other
    }
}

fn is_email_text(code: Code) -> bool {
    is_any(code, b"+-._") || is_alphanumeric(code)
}

impl Reader<'_> {
    fn peek(&self, at: usize) -> Code {
        peek(&self.stream.codes, at)
    }

    fn previous(&self, at: usize) -> Code {
        at.checked_sub(1).map_or(END, |at| self.stream.codes[at])
    }

    fn push(&mut self, kind: PieceKind, start: usize, end: usize) -> usize {
        self.pieces.push(Piece { kind, start, end });
        end
    }

    fn span(&self, start: usize, end: usize) -> Span {
        Span { start: self.source.byte(self.stream.start(start)), end: self.end(end) }
    }

    fn end(&self, end: usize) -> usize {
        self.source.byte(self.stream.end(end))
    }

    fn node(&mut self, node: Node, start: usize, end: usize) -> usize {
        self.push(PieceKind::Node(node), start, end)
    }

    fn read(&mut self) {
        let mut at = 0;
        while at < self.stream.codes.len() {
            at = self.construct(at).unwrap_or_else(|| {
                match self.pieces.last_mut() {
                    Some(piece) if matches!(piece.kind, PieceKind::Data) => piece.end = at + 1,
                    _ => {
                        self.push(PieceKind::Data, at, at + 1);
                    }
                }
                at + 1
            });
        }
    }

    /// Read what starts at `at`, other than plain text; gives where it ends.
    fn construct(&mut self, at: usize) -> Option<usize> {
        let code = self.stream.codes[at];
        if code == EOL {
            let end = all_spaces(&self.stream.codes, at + 1);
            return Some(self.push(PieceKind::LineEnding, at, end));
        }
        let Ok(byte) = u8::try_from(code) else {
            return None;
        };
        match byte {
            b'[' => self
                .task(at)
                .or_else(|| self.footnote(at))
                .or_else(|| Some(self.label_start(at, false))),
            b'!' if is(self.peek(at + 1), b'[') => Some(self.label_start(at, true)),
            b']' => self.label_end(at).or_else(|| self.footnote_after_mark(at)),
            b'\\' if self.peek(at + 1) == EOL => {
                let node = Node::Break(self.span(at, at + 1));
                Some(self.node(node, at, at + 1))
            }
            b'\\' if is_ascii_punctuation(self.peek(at + 1)) => {
                Some(self.push(PieceKind::Escape, at, at + 2))
            }
            b'&' => {
                let (end, value) = character_reference(&self.stream.codes, at)?;
                Some(self.push(PieceKind::Reference(value), at, end))
            }
            b'<' => self.autolink(at).or_else(|| self.html(at)),
            b'`' | b'$' if self.can_follow_itself(at) => self.code(at),
            b':' if self.can_follow_itself(at) => self.directive(at),
            b'~' if self.can_follow_itself(at) => self.sequence(at),
            b'*' => self.sequence(at),
            b'_' => self.email(at).or_else(|| self.sequence(at)),
            b'h' | b'H' => self.email(at).or_else(|| self.protocol(at)),
            b'w' | b'W' => self.email(at).or_else(|| self.www(at)),
            _ if is_email_text(code) => self.email(at),
            _ => None,
        }
    }

    /// The same character is not before `at`, or is escaped there.
    fn can_follow_itself(&self, at: usize) -> bool {
        self.previous(at) != self.stream.codes[at]
            || matches!(self.pieces.last(), Some(Piece { kind: PieceKind::Escape, .. }))
    }

    fn task(&mut self, at: usize) -> Option<usize> {
        let mark = self.peek(at + 1);
        let checked = is_any(mark, b"xX");
        if at > 0
            || !self.place.task
            || !(checked || is_space_or_eol(mark))
            || !is(self.peek(at + 2), b']')
        {
            return None;
        }
        let after = all_spaces(&self.stream.codes, at + 3);
        let next = self.peek(at + 3);
        if next != EOL && (after == at + 3 || after >= self.stream.codes.len()) {
            return None;
        }
        self.checked = Some(checked);
        Some(at + 3)
    }

    fn footnote(&mut self, at: usize) -> Option<usize> {
        let codes = &self.stream.codes;
        let end = footnote_label(codes, at)?;
        self.footnote_reference(at, at + 2..end)
    }

    fn footnote_reference(&mut self, at: usize, label: Range<usize>) -> Option<usize> {
        let label = &self.stream.codes[label];
        let end = at + label.len() + 3;
        if !self.definitions.footnotes.contains(&normalize_identifier(label)) {
            return None;
        }
        let node = Node::FootnoteReference(tree::Footnote {
            label: decode(label),
            children: Vec::new(),
            span: self.span(at, end),
        });
        Some(self.node(node, at, end))
    }

    /// `![^label]`, which is no image but can be a `!` before a footnote.
    fn footnote_after_mark(&mut self, at: usize) -> Option<usize> {
        let index = self.pieces.iter().rposition(|piece| {
            matches!(
                piece.kind,
                PieceKind::LabelStart(_)
                    | PieceKind::Group(Group::Link { .. }, ..)
                    | PieceKind::Node(Node::FootnoteReference(_))
            )
        })?;
        let start = self.pieces[index].start + 1;
        let PieceKind::LabelStart(LabelStart { image: true, balanced: true, .. }) =
            self.pieces[index].kind
        else {
            return None;
        };
        let label = start + 2..at;
        if !is(self.peek(start + 1), b'^')
            || label.is_empty()
            || is_space_or_eol(self.peek(label.start))
            || !self
                .definitions
                .footnotes
                .contains(&normalize_identifier(&self.stream.codes[label.clone()]))
        {
            return None;
        }
        self.pieces.truncate(index);
        self.labels.retain(|label| *label < index);
        self.push(PieceKind::Data, start - 1, start);
        self.footnote_reference(start, label)
    }

    fn label_start(&mut self, at: usize, image: bool) -> usize {
        self.labels.push(self.pieces.len());
        let start = LabelStart { image, balanced: false, inactive: false };
        self.push(PieceKind::LabelStart(start), at, at + 1 + usize::from(image))
    }

    fn label_state(&mut self, index: usize) -> &mut LabelStart {
        match &mut self.pieces[index].kind {
            PieceKind::LabelStart(start) => start,
            _ => unreachable!("only label starts are in `labels`"),
        }
    }

    fn label_end(&mut self, at: usize) -> Option<usize> {
        while let Some(index) = self.labels.last().copied()
            && self.label_state(index).balanced
        {
            self.labels.pop();
        }
        let open = *self.labels.last()?;
        let LabelStart { image, inactive, .. } = *self.label_state(open);
        let end = if inactive { None } else { self.link_end(self.pieces[open].end, at) };
        let Some((end, resource)) = end else {
            self.label_state(open).balanced = true;
            return None;
        };
        self.labels.pop();
        let start = self.pieces[open].start;
        let mut inside = self.pieces.split_off(open);
        inside.remove(0);
        let nesting = &*self.definitions.nesting;
        match_inside(&mut inside, nesting);
        if !image {
            // Links cannot be in links.
            for piece in self.pieces.iter_mut().rev() {
                match &mut piece.kind {
                    PieceKind::LabelStart(start) if !start.image => {
                        if start.inactive {
                            break;
                        }
                        start.inactive = true;
                    }
                    PieceKind::Group(Group::Link { image: false, .. }, ..) => break,
                    _ => {}
                }
            }
        }
        let kind = PieceKind::group(Group::Link { image, resource }, inside, nesting);
        Some(self.push(kind, start, end))
    }

    /// What comes after the `]` of a link, for a label that starts at `label`.
    fn link_end(&self, label: usize, at: usize) -> Option<(usize, Option<Resource>)> {
        let codes = &self.stream.codes;
        let is_defined =
            |label: &[Code]| self.definitions.links.contains(&normalize_identifier(label));
        let next = self.peek(at + 1);
        if is(next, b'(')
            && let Some((end, resource)) = resource(codes, at + 1)
        {
            return Some((end, Some(resource)));
        }
        if is(next, b'[')
            && let Some(end) = super::scan::label(codes, at + 1)
            && is_defined(&codes[at + 2..end - 1])
        {
            return Some((end, None));
        }
        if !is_defined(&codes[label..at]) {
            return None;
        }
        if is(next, b'[') {
            return is(self.peek(at + 2), b']').then_some((at + 3, None));
        }
        Some((at + 1, None))
    }

    /// Code or math between runs of the same marker.
    fn code(&mut self, at: usize) -> Option<usize> {
        let codes = &self.stream.codes;
        let marker = codes[at];
        let size = run(codes, at, marker);
        let mut from = at + size;
        let mut to = from;
        loop {
            to += codes[to..].iter().position(|code| *code == marker)?;
            let found = run(codes, to, marker);
            if found == size {
                break;
            }
            to += found;
        }
        let end = to + size;
        let is_padding = |code: Code| code == 32 || code == EOL;
        if is_padding(codes[from])
            && is_padding(codes[to - 1])
            && codes[from..to].iter().any(|code| !is_padding(*code))
        {
            from += 1;
            to -= 1;
        }
        let mut value = serialize(&codes[from..to]);
        if self.place.table && is(marker, b'`') {
            value = value.replace("\\|", "|");
        }
        let text = tree::Text { value, span: self.span(at, end) };
        let node = if is(marker, b'`') { Node::InlineCode(text) } else { Node::InlineMath(text) };
        Some(self.node(node, at, end))
    }

    fn directive(&mut self, at: usize) -> Option<usize> {
        let codes = &self.stream.codes;
        let mut end = directive_name(codes, at + 1)?;
        if is(self.peek(end), b':') {
            return None;
        }
        let name = serialize(&codes[at + 1..end]);
        let mut label = Vec::new();
        if let Some((after, range)) = directive_label(codes, end, false) {
            label = self.stream.pieces(range);
            end = after;
        }
        let mut attributes = None;
        if let Some(after) = directive_attributes(codes, end, false) {
            attributes = Some(serialize(&codes[end..after]));
            end = after;
        }
        let node = Node::Directive(tree::Directive {
            kind: DirectiveKind::Text,
            name,
            attributes,
            label,
            children: Vec::new(),
            span: self.span(at, end),
        });
        Some(self.node(node, at, end))
    }

    fn sequence(&mut self, at: usize) -> Option<usize> {
        let marker = self.stream.codes[at];
        let size = run(&self.stream.codes, at, marker);
        let delete = is(marker, b'~');
        if delete && size > 2 {
            return None;
        }
        let end = at + size;
        let (before_code, after_code) = (self.previous(at), self.peek(end));
        let (before, after) = (classify(before_code), classify(after_code));
        let mut opens = after == Class::Other
            || (after == Class::Punctuation && before != Class::Other)
            || (!delete && is(after_code, b'~'));
        let mut closes = before == Class::Other
            || (before == Class::Punctuation && after != Class::Other)
            || (!delete && is(before_code, b'~'));
        if is(marker, b'_') {
            (opens, closes) = (
                opens && (before != Class::Other || !closes),
                closes && (after != Class::Other || !opens),
            );
        }
        self.delete_first.get_or_insert(delete);
        Some(self.push(PieceKind::Sequence { marker, opens, closes }, at, end))
    }

    /// `<https://example.com>` or `<name@example.com>`.
    fn autolink(&mut self, at: usize) -> Option<usize> {
        let codes = &self.stream.codes;
        let start = at + 1;
        let mut end = start;
        if is_alpha(self.peek(start)) {
            end += 1;
            while end < start + 32
                && (is_any(self.peek(end), b"+-.") || is_alphanumeric(self.peek(end)))
            {
                end += 1;
            }
            if end > start + 1 && is(self.peek(end), b':') {
                end += 1;
                loop {
                    let code = self.peek(end);
                    if is(code, b'>') {
                        let url = serialize(&codes[start..end]);
                        return Some(self.address(at, end + 1, start..end, url));
                    }
                    if code == END || is_any(code, b" <") || is_control(code) {
                        return None;
                    }
                    end += 1;
                }
            }
        }
        while is_any(self.peek(end), b"#$%&'*+-/=?^_`{|}~.") || is_alphanumeric(self.peek(end)) {
            end += 1;
        }
        if end == start || !is(self.peek(end), b'@') {
            return None;
        }
        loop {
            // A label of the domain, of at most 63 characters, that ends in a letter or a digit.
            end += 1;
            let label = end;
            while is(self.peek(end), b'-') || is_alphanumeric(self.peek(end)) {
                end += 1;
            }
            if end == label
                || end > label + 63
                || is(self.peek(label), b'-')
                || is(self.peek(end - 1), b'-')
            {
                return None;
            }
            if is(self.peek(end), b'>') {
                let url = format!("mailto:{}", serialize(&codes[start..end]));
                return Some(self.address(at, end + 1, start..end, url));
            }
            if !is(self.peek(end), b'.') {
                return None;
            }
        }
    }

    /// Add a link whose text is its address.
    fn address(&mut self, at: usize, end: usize, text: Range<usize>, url: String) -> usize {
        let value = serialize(&self.stream.codes[text.clone()]);
        let text = tree::Text { value, span: self.span(text.start, text.end) };
        let node = Node::Link(tree::Link {
            url,
            title: None,
            children: vec![Node::Text(text)],
            span: self.span(at, end),
        });
        self.node(node, at, end)
    }

    /// Addresses in a label are left alone, since the label may be a link itself.
    fn in_label(&mut self) -> bool {
        (0..self.labels.len()).rev().any(|label| {
            let index = self.labels[label];
            !self.label_state(index).balanced
        })
    }

    fn email(&mut self, at: usize) -> Option<usize> {
        let previous = self.previous(at);
        if is(previous, b'/') || is_email_text(previous) {
            return None;
        }
        let mut end = at;
        while is_email_text(self.peek(end)) {
            end += 1;
        }
        if !is(self.peek(end), b'@') || self.in_label() {
            return None;
        }
        end += 1;
        let mut dot = false;
        loop {
            let code = self.peek(end);
            if is(code, b'.') {
                if !is_alphanumeric(self.peek(end + 1)) {
                    break;
                }
                dot = true;
            } else if !is_any(code, b"-_") && !is_alphanumeric(code) {
                break;
            }
            end += 1;
        }
        if !dot || !is_alpha(self.previous(end)) {
            return None;
        }
        let url = format!("mailto:{}", serialize(&self.stream.codes[at..end]));
        Some(self.address(at, end, at..end, url))
    }

    fn www(&mut self, at: usize) -> Option<usize> {
        let previous = self.previous(at);
        if previous != END && !is_any(previous, b"(*_[]~") && !is_space_or_eol(previous) {
            return None;
        }
        if !(at..at + 3).all(|at| is_any(self.peek(at), b"wW"))
            || !is(self.peek(at + 3), b'.')
            || self.peek(at + 4) == END
            || self.in_label()
        {
            return None;
        }
        let end = self.domain_and_path(at)?;
        let url = format!("http://{}", serialize(&self.stream.codes[at..end]));
        Some(self.address(at, end, at..end, url))
    }

    fn protocol(&mut self, at: usize) -> Option<usize> {
        if is_alpha(self.previous(at)) {
            return None;
        }
        let mut end = at;
        for byte in *b"http" {
            if !is_any(self.peek(end), &[byte, byte.to_ascii_uppercase()]) {
                return None;
            }
            end += 1;
        }
        end += usize::from(is_any(self.peek(end), b"sS"));
        if !is(self.peek(end), b':') || !(end + 1..end + 3).all(|at| is(self.peek(at), b'/')) {
            return None;
        }
        end += 3;
        let next = self.peek(end);
        if classify(next) != Class::Other || is_control(next) || self.in_label() {
            return None;
        }
        end = self.domain_and_path(end)?;
        let url = serialize(&self.stream.codes[at..end]);
        Some(self.address(at, end, at..end, url))
    }

    fn domain_and_path(&self, mut at: usize) -> Option<usize> {
        let mut seen = false;
        // Whether there is a `_` in the last part of the domain, and in the part before it.
        let (mut last, mut before) = (false, false);
        loop {
            let code = self.peek(at);
            if is_any(code, b"._") {
                if self.is_trail(at) {
                    break;
                }
                if is(code, b'_') {
                    last = true;
                } else {
                    before = last;
                    last = false;
                }
            } else if !is(code, b'-') && classify(code) != Class::Other {
                break;
            } else {
                seen = true;
            }
            at += 1;
        }
        if last || before || !seen {
            return None;
        }
        let (mut open, mut close) = (0, 0);
        loop {
            let code = self.peek(at);
            if is(code, b'(') {
                open += 1;
            } else if is(code, b')') && close < open {
                close += 1;
            } else if is_any(code, b"!\"&')*,.:;<?]_~") {
                if self.is_trail(at) {
                    return Some(at);
                }
                close += usize::from(is(code, b')'));
            } else if classify(code) == Class::Space {
                return Some(at);
            }
            at += 1;
        }
    }

    /// Only punctuation follows, up to a space, which is then not part of an address.
    fn is_trail(&self, mut at: usize) -> bool {
        loop {
            let code = self.peek(at);
            if is(code, b'&') {
                at += 1;
                let start = at;
                while is_alpha(self.peek(at)) {
                    at += 1;
                }
                if at == start || !is(self.peek(at), b';') {
                    return false;
                }
            } else if is(code, b']') {
                let next = self.peek(at + 1);
                if is_any(next, b"([") || classify(next) == Class::Space {
                    return true;
                }
            } else if !is_any(code, b"!\"')*,.:;?_~") {
                return is(code, b'<') || classify(code) == Class::Space;
            }
            at += 1;
        }
    }

    fn html(&mut self, at: usize) -> Option<usize> {
        let end = self.html_end(at)?;
        let mut value = String::new();
        let mut line = at;
        for index in at..end {
            if self.stream.codes[index] == EOL {
                value.push_str(&serialize(&self.stream.codes[line..=index]));
                line = spaces(&self.stream.codes, index + 1, 3);
            }
        }
        value.push_str(&serialize(&self.stream.codes[line..end]));
        let node = Node::Html(tree::Text { value, span: self.span(at, end) });
        Some(self.node(node, at, end))
    }

    fn html_end(&mut self, at: usize) -> Option<usize> {
        let codes = &self.stream.codes;
        let starts = |text: &str| {
            text.bytes().enumerate().all(|(index, byte)| is(peek(codes, at + index), byte))
        };
        let find = |from: usize, close: &str, missing: &mut bool| {
            if *missing {
                return None;
            }
            let close: Vec<_> = close.bytes().map(Code::from).collect();
            let from = from.min(codes.len());
            let found = codes[from..].windows(close.len()).position(|part| part == close);
            *missing = found.is_none();
            found.map(|index| from + index + close.len())
        };
        if starts("<!--") {
            if starts("<!-->") {
                return Some(at + 5);
            }
            if starts("<!--->") {
                return Some(at + 6);
            }
            return find(at + 4, "-->", &mut self.missing.comment);
        }
        if starts("<![CDATA[") {
            return find(at + 9, "]]>", &mut self.missing.cdata);
        }
        if starts("<?") {
            return find(at + 2, "?>", &mut self.missing.instruction);
        }
        if starts("<!") {
            return if is_alpha(peek(codes, at + 2)) {
                find(at + 3, ">", &mut self.missing.declaration)
            } else {
                None
            };
        }
        let closing = starts("</");
        let mut end = at + 1 + usize::from(closing);
        if !is_alpha(peek(codes, end)) {
            return None;
        }
        while is(peek(codes, end), b'-') || is_alphanumeric(peek(codes, end)) {
            end += 1;
        }
        if closing {
            end = whitespace(codes, end);
            return is(peek(codes, end), b'>').then_some(end + 1);
        }
        if !is_any(peek(codes, end), b"/>") && !is_space_or_eol(peek(codes, end)) {
            return None;
        }
        loop {
            end = whitespace(codes, end);
            let code = peek(codes, end);
            if is(code, b'/') {
                return is(peek(codes, end + 1), b'>').then_some(end + 2);
            }
            if !is_any(code, b":_") && !is_alpha(code) {
                return is(code, b'>').then_some(end + 1);
            }
            while is_any(peek(codes, end), b"-.:_") || is_alphanumeric(peek(codes, end)) {
                end += 1;
            }
            end = whitespace(codes, end);
            if !is(peek(codes, end), b'=') {
                continue;
            }
            end = whitespace(codes, end + 1);
            let first = peek(codes, end);
            if first == END || is_any(first, b"<=>`") {
                return None;
            }
            end += 1;
            if is_any(first, b"\"'") {
                end += codes[end..].iter().position(|code| *code == first)? + 1;
            } else {
                while !is_any(peek(codes, end), b"/>") && !is_space_or_eol(peek(codes, end)) {
                    if peek(codes, end) == END || is_any(peek(codes, end), b"\"'<=`") {
                        return None;
                    }
                    end += 1;
                }
            }
            if !is_any(peek(codes, end), b"/>") && !is_space_or_eol(peek(codes, end)) {
                return None;
            }
        }
    }

    /// The nodes for pieces. Spaces at the end are dropped when `last`.
    fn nodes(&self, pieces: Vec<Piece>, last: bool) -> Vec<Node> {
        let codes = &self.stream.codes;
        let mut nodes: Vec<Node> = Vec::new();
        let add = |nodes: &mut Vec<Node>, value: &str, start: usize, end: usize| {
            if let Some(Node::Text(text)) = nodes.last_mut() {
                text.value.push_str(value);
                text.span.end = self.end(end);
            } else {
                let text = tree::Text { value: value.into(), span: self.span(start, end) };
                nodes.push(Node::Text(text));
            }
        };
        let mut pieces = pieces.into_iter().peekable();
        while let Some(Piece { kind, start, mut end }) = pieces.next() {
            match kind {
                PieceKind::Data | PieceKind::Sequence { .. } | PieceKind::LabelStart(_) => {
                    while let Some(next) = pieces.next_if(|next| is_plain(&next.kind)) {
                        end = next.end;
                    }
                    let mut text = end;
                    let next = pieces.peek().map(|next| &next.kind);
                    let line_ends = matches!(next, Some(PieceKind::LineEnding));
                    if line_ends || (next.is_none() && last) {
                        while text > start && is_space(codes[text - 1]) {
                            text -= 1;
                        }
                    }
                    if text > start {
                        add(&mut nodes, &serialize(&codes[start..text]), start, text);
                    }
                    if line_ends && end - text >= 2 && !codes[text..end].contains(&TAB) {
                        nodes.push(Node::Break(self.span(text, end)));
                    }
                }
                PieceKind::LineEnding => {
                    if let Some(Node::Break(span)) = nodes.last_mut() {
                        span.end = self.end(start + 1);
                    } else {
                        add(&mut nodes, "\n", start, start + 1);
                    }
                }
                PieceKind::Escape => {
                    add(&mut nodes, &serialize(&codes[start + 1..end]), start, end);
                }
                PieceKind::Reference(value) => add(&mut nodes, &value, start, end),
                PieceKind::Node(node) => nodes.push(node),
                PieceKind::Group(group, inside, _) => {
                    let children = self.nodes(inside, false);
                    let span = self.span(start, end);
                    nodes.push(group.node(children, span));
                }
            }
        }
        nodes
    }
}

fn is_plain(kind: &PieceKind) -> bool {
    matches!(kind, PieceKind::Data | PieceKind::Sequence { .. } | PieceKind::LabelStart(_))
}

impl Group {
    fn node(self, children: Vec<Node>, span: Span) -> Node {
        match self {
            Group::Emphasis => Node::Emphasis(tree::Parent { children, span }),
            Group::Strong => Node::Strong(tree::Parent { children, span }),
            Group::Delete => Node::Delete(tree::Parent { children, span }),
            Group::Link { image: false, resource: None } => {
                Node::LinkReference(tree::Parent { children, span })
            }
            Group::Link { image: false, resource: Some(Resource { url, title }) } => {
                Node::Link(tree::Link { url, title, children, span })
            }
            Group::Link { image: true, resource } => {
                let is_reference = resource.is_none();
                let Resource { url, title } = resource.unwrap_or_default();
                let image = tree::Image { url, title, alt: String::new(), label: children, span };
                if is_reference { Node::ImageReference(image) } else { Node::Image(image) }
            }
        }
    }
}

fn resource(codes: &[Code], from: usize) -> Option<(usize, Resource)> {
    let mut at = whitespace(codes, from + 1);
    let mut resource = Resource::default();
    if !is(peek(codes, at), b')') {
        let (end, url) = destination(codes, at, 32)?;
        resource.url = decode(&codes[url]);
        at = whitespace(codes, end);
        if at > end && is_any(peek(codes, at), b"\"'(") {
            let (end, title) = title(codes, at)?;
            resource.title = title;
            at = whitespace(codes, end);
        }
    }
    is(peek(codes, at), b')').then_some((at + 1, resource))
}

/// Match what is in a link or in emphasis.
fn match_inside(pieces: &mut Vec<Piece>, nesting: &Nesting) {
    match_delete(pieces, nesting);
    match_emphasis(pieces, false, nesting);
}

fn match_delete(pieces: &mut Vec<Piece>, nesting: &Nesting) {
    let mut result: Vec<Piece> = Vec::with_capacity(pieces.len());
    // Where the opening markers are, for `~` and for `~~`.
    let mut openers: [Vec<usize>; 2] = Default::default();
    for piece in pieces.drain(..) {
        if let PieceKind::Sequence { marker, opens, closes } = piece.kind
            && is(marker, b'~')
        {
            let double = usize::from(piece.end - piece.start > 1);
            if closes && let Some(open) = openers[double].pop() {
                let mut inside = result.split_off(open + 1);
                match_emphasis(&mut inside, false, nesting);
                openers.iter_mut().for_each(|list| list.retain(|other| *other < open));
                let start = result[open].start;
                let kind = PieceKind::group(Group::Delete, inside, nesting);
                result[open] = Piece { kind, start, end: piece.end };
                continue;
            }
            if opens {
                openers[double].push(result.len());
            }
        }
        result.push(piece);
    }
    *pieces = result;
}

/// Match `*` and `_`; `with_delete` when `~` is not matched yet, for what is inside.
fn match_emphasis(pieces: &mut Vec<Piece>, with_delete: bool, nesting: &Nesting) {
    let mut result: Vec<Piece> = Vec::with_capacity(pieces.len());
    // Where the opening markers are.
    let mut openers: Vec<usize> = Vec::new();
    // How many of those are known not to go with a kind of closing marker.
    let mut skipped = [0; 12];
    for mut piece in pieces.drain(..) {
        let PieceKind::Sequence { marker, opens, closes } = piece.kind else {
            result.push(piece);
            continue;
        };
        if is(marker, b'~') {
            result.push(piece);
            continue;
        }
        while closes && piece.end > piece.start {
            let size = piece.end - piece.start;
            let kind = size % 3 * 4 + usize::from(opens) * 2 + usize::from(is(marker, b'*'));
            let from = skipped[kind];
            let goes = |open: &usize| goes_with(&result[*open], marker, opens, size);
            let Some(found) = openers[from..].iter().rposition(goes) else {
                skipped[kind] = openers.len();
                break;
            };
            openers.truncate(from + found + 1);
            // With another size, the opening marker can go with others.
            skipped.iter_mut().for_each(|count| *count = (*count).min(from + found));
            let open = openers[from + found];
            let mut inside = result.split_off(open + 1);
            if with_delete {
                match_delete(&mut inside, nesting);
            }
            // A marker that opened something and can close too may have a size by now that goes with
            // one before it.
            nesting.deeper(|| match_emphasis(&mut inside, false, nesting));
            let opener = &mut result[open];
            let strong = size > 1 && opener.end - opener.start > 1;
            let (group, used) = if strong { (Group::Strong, 2) } else { (Group::Emphasis, 1) };
            opener.end -= used;
            piece.start += used;
            let start = opener.end;
            if opener.start == opener.end {
                result.pop();
                openers.pop();
            }
            let kind = PieceKind::group(group, inside, nesting);
            result.push(Piece { kind, start, end: piece.start });
        }
        if piece.end > piece.start {
            if opens {
                openers.push(result.len());
            }
            result.push(piece);
        }
    }
    for piece in &mut result {
        // It is text now, also for what goes around this.
        if matches!(piece.kind, PieceKind::Sequence { marker, .. } if !is(marker, b'~')) {
            piece.kind = PieceKind::Data;
        }
    }
    *pieces = result;
}

/// Whether an opening marker goes with a closing one, which has `size` characters and can open too
/// when `opens`.
fn goes_with(opener: &Piece, marker: Code, opens: bool, size: usize) -> bool {
    let PieceKind::Sequence { marker: other, closes, .. } = opener.kind else {
        return false;
    };
    let sum = size + opener.end - opener.start;
    other == marker && !((closes || opens) && !size.is_multiple_of(3) && sum.is_multiple_of(3))
}
