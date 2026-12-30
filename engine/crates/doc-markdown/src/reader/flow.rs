//! Lines to blocks, inside one container. It follows the `flow` part of `micromark`: a line is only
//! judged once the lines before it are, since the containers of a line depend on them.

use super::line::*;
use super::scan::*;
use super::source::*;
use super::tree::{self, Align, Node, Span};
use super::{Definitions, normalize_identifier};
use std::ops::Range;

/// A block, or something between blocks that decides how loose a list is and where it ends.
#[derive(Debug)]
pub struct Event {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Container {
    Quote,
    List { ordered: bool, spread: bool },
    Item { spread: bool },
    Footnote { label: String },
}

#[derive(Debug)]
pub enum Kind {
    LineEnding,
    BlankLineEnding,
    /// Spaces before something.
    Prefix,
    /// The indent of a list item's further lines.
    ItemIndent,
    QuotePrefix,
    ItemPrefix {
        number: Option<u32>,
    },
    FootnoteIndent,
    Enter(Container),
    Exit(Container),
    Block(Block),
}

#[derive(Debug)]
pub enum Block {
    /// Without text that is still to be read.
    Done(Node),
    /// Where its text is, and whether it can start with a task's check box.
    Paragraph(Vec<Range<usize>>, bool),
    /// A paragraph whose text is read, and whether its check box is checked, if it has one.
    Item(Node, Option<bool>),
    /// Its depth, where its text is, and where it starts when that is not where the text does.
    Heading(u8, Vec<Range<usize>>, Option<usize>),
    Table(Vec<Option<Align>>, Vec<Vec<Range<usize>>>),
    Directive(Directive),
}

#[derive(Debug)]
pub struct Directive {
    pub name: String,
    pub attributes: Option<String>,
    pub label: Option<Range<usize>>,
    /// The lines in a container, or `None` for a leaf.
    pub lines: Option<Vec<Range<usize>>>,
    /// What the lines are, once they are read.
    pub events: Vec<Event>,
    /// The text of the label, once it is read.
    pub text: Vec<Node>,
}

/// The block that the next line may be part of.
enum State {
    Start,
    /// The first line of a paragraph, or of a table.
    Head {
        line: Range<usize>,
        task: bool,
    },
    Content {
        lines: Vec<Range<usize>>,
        table: Option<Range<usize>>,
        task: bool,
    },
    Lines(Lines),
    Indented {
        value: String,
        blank: Vec<Range<usize>>,
    },
}

/// A block that goes on until a line that closes it.
struct Lines {
    kind: LinesKind,
    value: String,
}

enum LinesKind {
    Code { marker: Code, size: usize, indent: usize, lang: Option<String>, meta: Option<String> },
    Math { size: usize, indent: usize },
    Html(u8),
    Directive { size: usize, indent: usize, directive: Directive },
    Frontmatter(Vec<Range<usize>>),
}

struct Table {
    align: Vec<Option<Align>>,
    rows: Vec<Vec<Range<usize>>>,
    span: Span,
}

/// What came before the first paragraph, which can have a task's check box right after the marker.
#[derive(Clone, Copy, PartialEq)]
enum Before {
    Nothing,
    BlankLine,
    Other,
}

pub struct Flow {
    state: State,
    /// Where the open block starts, and ends so far, without the line ending after it.
    span: Span,
    /// There is a line ending after the open block.
    ended: bool,
    table: Option<Table>,
    before: Before,
    /// Where the paragraph before open HTML starts, while it is not certain that it ends there.
    held: Option<usize>,
}

/// What the lines are read from and into.
pub struct Output<'a> {
    pub source: &'a Source,
    pub definitions: &'a mut Definitions,
    pub events: &'a mut Vec<Event>,
}

impl Output<'_> {
    /// Add a block, in place of the prefixes of its lines.
    fn place(&mut self, start: usize, end: usize, kind: Kind) {
        let from =
            self.events.iter().rposition(|event| event.start <= start).map_or(0, |at| at + 1);
        let inside = self.events[from..].iter().take_while(|event| event.start < end).count();
        self.events.splice(from..from + inside, [Event { kind, start, end }]);
    }

    fn done(&mut self, start: usize, end: usize, node: impl FnOnce(Span) -> Node) {
        let span = Span { start: self.source.byte(start), end: self.source.byte(end) };
        self.place(start, end, Kind::Block(Block::Done(node(span))));
    }

    fn line_ending(&mut self, at: usize) {
        self.place(at, at, Kind::LineEnding);
    }
}

fn strip_one_newline(value: &mut String) {
    if value.ends_with('\n') {
        value.pop();
    }
}

impl Flow {
    pub fn new(after_item_prefix: bool) -> Self {
        Self {
            state: State::Start,
            span: Span::default(),
            ended: false,
            table: None,
            before: if after_item_prefix { Before::Nothing } else { Before::Other },
            held: None,
        }
    }

    /// A line in the middle of a block, such as a paragraph.
    pub fn is_open(&self) -> bool {
        !matches!(self.state, State::Start)
    }

    /// In a block in which containers cannot start.
    pub fn is_concrete(&self) -> bool {
        matches!(self.state, State::Lines(_))
    }

    pub fn is_open_before(&self, at: usize) -> bool {
        self.is_open() && self.held.unwrap_or(self.span.start) < at
    }

    /// Read a line: what is left of it after its containers. It is lazy when it leaves some out.
    pub fn line(&mut self, out: &mut Output, line: Range<usize>, lazy: bool) {
        let codes = &out.source.codes;
        let ended = line.end > line.start && codes[line.end - 1] == EOL;
        let end = line.end - usize::from(ended);
        match std::mem::replace(&mut self.state, State::Start) {
            State::Start => self.start(out, line, lazy),
            State::Head { line: head, task } => {
                if !lazy
                    && let Some(columns) = table_columns(codes, head.start)
                    && let Some(align) = table_alignment(codes, line.start, columns)
                {
                    out.line_ending(head.end - 1);
                    self.table = Some(Table {
                        align,
                        rows: vec![table_row(codes, head.start)],
                        span: Span { start: head.start, end },
                    });
                    if ended {
                        out.line_ending(end);
                    }
                    return;
                }
                self.content(out, vec![head], line, lazy, task);
            }
            State::Content { mut lines, table, task } => {
                if let Some(head) = table {
                    if !lazy
                        && let Some(columns) = table_columns(codes, head.start)
                        && table_alignment(codes, line.start, columns).is_some()
                    {
                        let start = all_spaces(codes, head.start);
                        self.end_content(out, &lines, None, task);
                        self.span = Span { start, end: head.end - 1 };
                        self.state = State::Head { line: start..head.end, task: false };
                        return self.line(out, line, lazy);
                    }
                    lines.push(head);
                }
                self.content(out, lines, line, lazy, task);
            }
            State::Indented { mut value, mut blank } => {
                let at = spaces(codes, line.start, 4);
                if !lazy && at == line.start + 4 {
                    for _ in blank.drain(..) {
                        value.push('\n');
                    }
                    value.push('\n');
                    value.push_str(&serialize(&codes[at..end]));
                    self.span.end = end;
                    self.ended = ended;
                    self.state = State::Indented { value, blank };
                } else if !lazy && ended && blank_after(codes, line.start) {
                    blank.push(line);
                    self.state = State::Indented { value, blank };
                } else {
                    self.end_indented(out, value, blank);
                    self.start(out, line, lazy);
                }
            }
            State::Lines(lines) => self.further_line(out, lines, line, end, lazy),
        }
    }

    fn further_line(
        &mut self,
        out: &mut Output,
        mut lines: Lines,
        line: Range<usize>,
        end: usize,
        lazy: bool,
    ) {
        let codes = &out.source.codes;
        let before_blank = matches!(lines.kind, LinesKind::Html(6..));
        if lazy || (before_blank && blank_after(codes, line.start)) {
            self.end_lines(out, lines, false);
            return self.start(out, line, lazy);
        }
        self.span.end = end;
        self.ended = line.end > end;
        lines.value.push('\n');
        let strip = |indent: usize| spaces(codes, line.start, indent);
        let closed = match &mut lines.kind {
            LinesKind::Code { marker, size, .. } => closes_fence(codes, line.start, *marker, *size),
            LinesKind::Math { size, .. } => {
                closes_fence(codes, line.start, Code::from(b'$'), *size)
            }
            LinesKind::Html(kind) => html_closes(codes, *kind, line.start, false),
            LinesKind::Directive { size, .. } => {
                closes_fence(codes, line.start, Code::from(b':'), *size)
            }
            LinesKind::Frontmatter(_) => {
                let size = run(codes, line.start, Code::from(b'-'));
                size == 3 && blank_after(codes, line.start + size)
            }
        };
        match &mut lines.kind {
            LinesKind::Html(_) => lines.value.push_str(&serialize(&codes[line.start..end])),
            _ if closed => {}
            LinesKind::Code { indent, .. } | LinesKind::Math { indent, .. } => {
                lines.value.push_str(&serialize(&codes[strip(*indent)..end]));
            }
            LinesKind::Directive { indent, directive, .. } => {
                let start = strip(*indent);
                directive.lines.get_or_insert_default().push(start..line.end);
            }
            LinesKind::Frontmatter(all) => {
                lines.value.push_str(&serialize(&codes[line.start..end]));
                all.push(line);
            }
        }
        if closed {
            self.end_lines(out, lines, true);
        } else {
            self.state = State::Lines(lines);
        }
    }

    /// End a block that a line closes, or that ends before its last line ending.
    fn end_lines(&mut self, out: &mut Output, lines: Lines, closed: bool) {
        self.held = None;
        let Lines { kind, value } = lines;
        let Span { start, end } = self.span;
        // Without the line endings after the opening fence and before the closing one.
        let content = |value: &str| {
            let value = value.strip_prefix('\n').unwrap_or(value);
            value.strip_suffix('\n').unwrap_or(value).to_owned()
        };
        match kind {
            LinesKind::Code { lang, meta, .. } => {
                let value = content(&value);
                out.done(start, end, |span| Node::Code(tree::Code { lang, meta, value, span }));
            }
            LinesKind::Math { .. } => {
                let value = content(&value);
                out.done(start, end, |span| Node::Math(tree::Text { value, span }));
            }
            LinesKind::Frontmatter(_) => {
                let value = content(&value);
                out.done(start, end, |span| Node::Yaml(tree::Text { value, span }));
            }
            LinesKind::Html(_) => {
                out.done(start, end, |span| Node::Html(tree::Text { value, span }));
            }
            LinesKind::Directive { mut directive, .. } => {
                let lines = directive.lines.get_or_insert_default();
                if !closed
                    && let Some(last) = lines.last_mut()
                    && last.end > end
                {
                    // Its last line ending comes after it.
                    last.end = end;
                    if last.start == last.end {
                        lines.pop();
                    }
                }
                out.place(start, end, Kind::Block(Block::Directive(directive)));
            }
        }
        if self.ended {
            out.line_ending(self.span.end);
        }
    }

    /// Read a line that is not part of an open block, other than a table.
    fn start(&mut self, out: &mut Output, line: Range<usize>, lazy: bool) {
        let codes = &out.source.codes;
        let ended = line.end > line.start && codes[line.end - 1] == EOL;
        let end = line.end - usize::from(ended);
        let at = all_spaces(codes, line.start);
        let before = std::mem::replace(&mut self.before, Before::Other);
        if at >= end {
            self.end_table(out);
            if at > line.start {
                out.place(line.start, at, Kind::Prefix);
            } else if before == Before::Nothing {
                self.before = Before::BlankLine;
            }
            if ended {
                out.place(end, line.end, Kind::BlankLineEnding);
            }
            return;
        }
        self.span = Span { start: at, end };
        self.ended = ended;
        let indent = at - line.start;
        if indent >= 4 {
            self.end_table(out);
            self.span.start = line.start;
            let value = serialize(&codes[line.start + 4..end]);
            if lazy {
                // Nothing goes on after a lazy line of code.
                self.end_indented(out, value, Vec::new());
            } else {
                self.state = State::Indented { value, blank: Vec::new() };
            }
            return;
        }
        if self.block(out, &line, at, end, indent) {
            self.end_table(out);
            return;
        }
        if let Some(table) = self.table.as_mut()
            && !lazy
        {
            table.rows.push(table_row(codes, at));
            table.span.end = end;
            if ended {
                out.line_ending(end);
            }
            return;
        }
        let task = before != Before::Other && indent == 0;
        self.state = if self.table.is_some() {
            self.end_table(out);
            State::Content { lines: std::iter::once(at..line.end).collect(), table: None, task }
        } else {
            State::Head { line: at..line.end, task }
        };
    }

    /// Read a line that starts a block, other than a paragraph or a table.
    fn block(
        &mut self,
        out: &mut Output,
        line: &Range<usize>,
        at: usize,
        end: usize,
        indent: usize,
    ) -> bool {
        let codes = &out.source.codes;
        let first = codes[at];
        let whole = |out: &mut Output, block: Block| {
            out.place(at, end, Kind::Block(block));
            if line.end > end {
                out.line_ending(end);
            }
            true
        };
        let mut open = |kind: LinesKind| {
            self.state = State::Lines(Lines { kind, value: String::new() });
            true
        };
        let text = |range: Range<usize>| decode(&codes[range]);
        if at == 0
            && is(first, b'-')
            && run(codes, 0, first) == 3
            && line.end > end
            && blank_after(codes, 3)
        {
            return open(LinesKind::Frontmatter(vec![line.clone()]));
        }
        if is_any(first, b"-*_") && thematic_break(codes, at) {
            let span = Span { start: out.source.byte(at), end: out.source.byte(end) };
            return whole(out, Block::Done(Node::ThematicBreak(span)));
        }
        if let Some((depth, text)) = atx_heading(codes, at, end) {
            return whole(out, Block::Heading(depth, vec![text], None));
        }
        if is(first, b'<')
            && let Some((kind, from)) = html(codes, at, false, false)
        {
            self.span.start = line.start;
            let value = serialize(&codes[line.start..end]);
            let lines = Lines { kind: LinesKind::Html(kind), value };
            if html_closes(codes, kind, from, true) {
                self.end_lines(out, lines, true);
            } else {
                self.state = State::Lines(lines);
            }
            return true;
        }
        if is_any(first, b"`~")
            && let Some(Fence { size, lang, meta }) = code_fence(codes, at, end)
        {
            let (lang, meta) = (lang.map(text), meta.map(text));
            return open(LinesKind::Code { marker: first, size, indent, lang, meta });
        }
        if is(first, b'$')
            && let Some(size) = math_fence(codes, at, end)
        {
            return open(LinesKind::Math { size, indent });
        }
        if is(first, b':')
            && let Some(parts) = directive(codes, at)
        {
            let directive = Directive {
                name: serialize(&codes[parts.name]),
                attributes: parts.attributes.map(|range| serialize(&codes[range])),
                label: parts.label,
                lines: None,
                events: Vec::new(),
                text: Vec::new(),
            };
            if parts.size == 2 {
                return whole(out, Block::Directive(directive));
            }
            return open(LinesKind::Directive { size: parts.size, indent, directive });
        }
        false
    }

    /// Read a line after the lines of a paragraph.
    fn content(
        &mut self,
        out: &mut Output,
        mut lines: Vec<Range<usize>>,
        line: Range<usize>,
        lazy: bool,
        task: bool,
    ) {
        let codes = &out.source.codes;
        let ended = codes[line.end - 1] == EOL;
        let end = line.end - usize::from(ended);
        let at = all_spaces(codes, line.start);
        if at >= end {
            self.end_content(out, &lines, None, task);
            return self.start(out, line, lazy);
        }
        let mut table = None;
        if at - line.start < 4 {
            let depth = if lazy { None } else { setext_underline(codes, at) };
            if let Some(depth) = depth {
                if self.end_content(out, &lines, Some((depth, end)), task) {
                    if ended {
                        out.line_ending(end);
                    }
                } else {
                    self.start(out, line, lazy);
                }
                return;
            }
            let first = codes[at];
            if (is_any(first, b"-*_") && thematic_break(codes, at))
                || atx_heading(codes, at, end).is_some()
                || (is(first, b'<') && html(codes, at, true, lazy).is_some())
                || (is_any(first, b"`~") && code_fence(codes, at, end).is_some())
                || (is(first, b'$') && math_fence(codes, at, end).is_some())
                || (is(first, b':') && directive(codes, at).is_some())
            {
                let start = lines[0].start;
                self.end_content(out, &lines, None, task);
                self.start(out, line, lazy);
                if lazy
                    && ended
                    && matches!(&self.state, State::Lines(lines) if matches!(lines.kind, LinesKind::Html(7)))
                {
                    self.held = Some(start);
                }
                return;
            }
            if table_columns(codes, line.start).is_some() {
                table = Some(line.clone());
            }
        }
        if table.is_none() {
            lines.push(line);
        }
        self.span.end = end;
        self.ended = ended;
        self.state = State::Content { lines, table, task };
    }

    /// End a paragraph, which can have definitions before it. With `heading`, the depth and the end
    /// of the line under it, the paragraph is a heading. Gives whether there is a paragraph.
    fn end_content(
        &mut self,
        out: &mut Output,
        lines: &[Range<usize>],
        heading: Option<(u8, usize)>,
        task: bool,
    ) -> bool {
        self.state = State::Start;
        let source = out.source;
        let last = lines.last().map_or(0, |line| line.end);
        let ended = last > 0 && source.codes[last - 1] == EOL;
        let end = last - usize::from(ended);
        let mut lines = lines.to_vec();
        if let Some(last) = lines.last_mut() {
            last.end = end;
        }
        let start = lines[0].start;
        let mut from = start;
        if is(source.codes[from], b'[') {
            let stream = Stream::new(source, &lines);
            let mut at = 0;
            while let Some((after, label)) = definition(&stream.codes, at) {
                out.definitions.links.insert(normalize_identifier(&stream.codes[label]));
                out.done(stream.start(at), stream.end(after), Node::Definition);
                at = stream.codes.len();
                if after < at {
                    out.line_ending(stream.start(after));
                    at = all_spaces(&stream.codes, after + 1);
                }
            }
            from = if at < stream.codes.len() { stream.start(at) } else { end };
        }
        lines.retain_mut(|line| {
            line.start = line.start.max(from);
            line.start < line.end
        });
        let paragraph = !lines.is_empty();
        if let (true, Some((depth, end))) = (paragraph, heading) {
            out.line_ending(last - 1);
            // `micromark` starts it at the definitions before it.
            out.place(from, end, Kind::Block(Block::Heading(depth, lines, Some(start))));
            return true;
        }
        if paragraph {
            out.place(from, end, Kind::Block(Block::Paragraph(lines, task)));
        }
        if ended {
            out.line_ending(end);
        }
        false
    }

    fn end_indented(&mut self, out: &mut Output, mut value: String, blank: Vec<Range<usize>>) {
        strip_one_newline(&mut value);
        out.done(self.span.start, self.span.end, |span| {
            Node::Code(tree::Code { lang: None, meta: None, value, span })
        });
        if self.ended {
            out.line_ending(self.span.end);
        }
        for line in blank {
            self.start(out, line, false);
        }
    }

    fn end_table(&mut self, out: &mut Output) {
        if let Some(Table { align, rows, span }) = self.table.take() {
            out.place(span.start, span.end, Kind::Block(Block::Table(align, rows)));
        }
    }

    /// There are no more lines. `lazy` is for a last line that is empty and leaves out containers.
    pub fn finish(mut self, out: &mut Output, lazy: bool) {
        match std::mem::replace(&mut self.state, State::Start) {
            State::Start => {}
            State::Head { line, task } => {
                self.end_content(out, &[line], None, task);
            }
            State::Content { mut lines, table, task } => {
                lines.extend(table);
                self.end_content(out, &lines, None, task);
            }
            State::Indented { value, blank } => self.end_indented(out, value, blank),
            State::Lines(Lines { kind: LinesKind::Frontmatter(lines), .. }) => {
                // It was not frontmatter, and there are no containers in it.
                let mut flow = Self::new(false);
                for (index, line) in lines.into_iter().enumerate() {
                    if index == 0 {
                        // The line that looked like the opening fence.
                        let end = line.end - 1;
                        out.done(line.start, end, Node::ThematicBreak);
                        out.line_ending(end);
                    } else {
                        flow.line(out, line, false);
                    }
                }
                flow.finish(out, lazy);
            }
            State::Lines(mut lines) => {
                // A block that nothing closed goes on to the end, the last line ending included.
                if self.ended && !lazy && !matches!(lines.kind, LinesKind::Html(6..)) {
                    self.span.end += 1;
                    self.ended = false;
                    lines.value.push('\n');
                }
                self.end_lines(out, lines, false);
            }
        }
        self.end_table(out);
    }
}
