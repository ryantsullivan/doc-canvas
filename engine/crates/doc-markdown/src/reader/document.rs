//! Lines to blocks and the containers around them: quotes, lists and footnotes. It follows the
//! `document` part of `micromark`.

use super::flow::{Container, Event, Flow, Kind, Output};
use super::line::{blank_after, thematic_break};
use super::scan::*;
use super::source::*;
use super::{Definitions, normalize_identifier};
use std::ops::Range;

/// An open container, and what decides whether a line is part of it.
struct Open {
    container: Container,
    list: Option<ListState>,
}

#[derive(Clone)]
struct ListState {
    marker: Code,
    /// How many columns the text of an item is in from the list.
    size: usize,
    /// The first line of the item has nothing after its marker.
    starts_blank: bool,
    /// It has had a blank line after that.
    further_blank: bool,
}

enum Continued {
    /// The line is part of the container; what is left of it starts here.
    Yes(usize),
    /// The line starts another item of the list.
    NextItem(usize),
}

struct Document<'a> {
    out: Output<'a>,
    stack: Vec<Open>,
    flow: Option<Flow>,
}

/// Read lines, each with its line ending, that may be pieces of the lines of the file.
pub fn document(
    source: &Source,
    definitions: &mut Definitions,
    lines: &[Range<usize>],
) -> Vec<Event> {
    let mut events = Vec::new();
    let out = Output { source, definitions, events: &mut events };
    let mut document = Document { out, stack: Vec::new(), flow: None };
    for line in lines {
        document.line(line);
        if !document.out.definitions.nesting.allows(document.stack.len()) {
            break;
        }
    }
    document.finish(lines.last());
    move_exits(&mut events);
    events
}

impl Document<'_> {
    fn push(&mut self, kind: Kind, start: usize, end: usize) {
        self.out.events.push(Event { kind, start, end });
    }

    fn line(&mut self, line: &Range<usize>) {
        let (mut at, mut continued) = self.continue_containers(line.start);
        let mut interrupt = false;
        let mut open = self.flow.is_none();
        let mut check = true;
        if continued == self.stack.len()
            && let Some(flow) = &self.flow
        {
            check = !flow.is_concrete();
            interrupt = flow.is_open();
        }
        let mut lazy = false;
        if check && !open {
            open = self.open_container(at, interrupt, None).is_some();
            if open {
                self.close_flow(false);
                self.exit(continued, at, self.out.events.len());
            } else {
                lazy = continued != self.stack.len();
            }
        }
        if open {
            while let Some((after, events, container)) = self.open_container(at, interrupt, None) {
                self.out.events.extend(events);
                self.stack.push(container);
                continued += 1;
                at = after;
                if !self.out.definitions.nesting.allows(self.stack.len()) {
                    return;
                }
            }
        }
        if at >= line.end {
            return;
        }
        let after_item =
            matches!(self.out.events.last(), Some(Event { kind: Kind::ItemPrefix { .. }, .. }));
        let flow = self.flow.get_or_insert_with(|| Flow::new(after_item));
        flow.line(&mut self.out, at..line.end, lazy);
        if lazy && !flow.is_open_before(line.start) {
            self.exit_before(continued, line.start);
        }
    }

    /// Find which containers go on in the line that starts at `line`. Gives where what is left of
    /// the line starts, and how many there are.
    fn continue_containers(&mut self, line: usize) -> (usize, usize) {
        let mut at = line;
        let mut continued = 0;
        while continued < self.stack.len() {
            match self.continue_container(continued, at) {
                Some(Continued::Yes(after)) => {
                    at = after;
                    continued += 1;
                }
                Some(Continued::NextItem(after)) => {
                    at = after;
                    continued += 1;
                    self.close_flow(false);
                    self.exit_before(continued, line);
                    break;
                }
                None => break,
            }
        }
        (at, continued)
    }

    fn continue_container(&mut self, index: usize, at: usize) -> Option<Continued> {
        let codes = &self.out.source.codes;
        let open = &mut self.stack[index];
        if let Some(list) = &mut open.list {
            let starts_blank = std::mem::take(&mut list.starts_blank);
            let further_blank = std::mem::take(&mut list.further_blank);
            if blank_after(codes, at) {
                list.starts_blank = starts_blank;
                list.further_blank = starts_blank || further_blank;
                let after = spaces(codes, at, list.size);
                if after > at {
                    self.push(Kind::ItemIndent, at, after);
                }
                return Some(Continued::Yes(after));
            }
            let after = spaces(codes, at, list.size);
            if !further_blank && after == at + list.size {
                self.push(Kind::ItemIndent, at, after);
                return Some(Continued::Yes(after));
            }
            let list = list.clone();
            let (after, events, item) = self.open_container(at, false, Some(&list))?;
            self.out.events.extend(events);
            self.stack[index].list = item.list;
            return Some(Continued::NextItem(after));
        }
        if matches!(open.container, Container::Footnote { .. }) {
            if blank_after(codes, at) {
                return Some(Continued::Yes(at));
            }
            let after = spaces(codes, at, 4);
            // `micromark` also takes the indent of the footnote around this one.
            let shared = after == at
                && self.out.events.last().is_some_and(|event| {
                    event.end == at && matches!(event.kind, Kind::FootnoteIndent)
                });
            return (after == at + 4 || shared).then(|| {
                self.push(Kind::FootnoteIndent, after.max(at + 4) - 4, after);
                Continued::Yes(after)
            });
        }
        let marker = spaces(codes, at, 3);
        is(peek(codes, marker), b'>').then(|| {
            if marker > at {
                self.push(Kind::Prefix, at, marker);
            }
            let after = spaces(codes, marker + 1, 1);
            self.push(Kind::QuotePrefix, marker, after);
            Continued::Yes(after)
        })
    }

    /// The container that starts at `line`, or the next item of `list`. With `interrupt`, it must be
    /// one that can end a paragraph.
    fn open_container(
        &mut self,
        line: usize,
        interrupt: bool,
        list: Option<&ListState>,
    ) -> Option<(usize, Vec<Event>, Open)> {
        let codes = &self.out.source.codes;
        let at = spaces(codes, line, 3);
        let first = peek(codes, at);
        let mut events = Vec::new();
        if at > line {
            events.push(Event { kind: Kind::Prefix, start: line, end: at });
        }
        if list.is_some() || is_any(first, b"*+-") || is_digit(first) {
            let (after, number, state) = list_item(codes, at, at - line, interrupt, list)?;
            let container = Container::List { ordered: number.is_some(), spread: false };
            if list.is_none() {
                let kind = Kind::Enter(container.clone());
                events.push(Event { kind, start: at, end: at });
            }
            events.push(Event { kind: Kind::ItemPrefix { number }, start: at, end: after });
            return Some((after, events, Open { container, list: Some(state) }));
        }
        let (after, container) = if is(first, b'>') {
            (spaces(codes, at + 1, 1), Container::Quote)
        } else {
            let end = footnote_label(codes, at)?;
            if !is(peek(codes, end + 1), b':') {
                return None;
            }
            let label = &codes[at + 2..end];
            self.out.definitions.footnotes.insert(normalize_identifier(label));
            (all_spaces(codes, end + 2), Container::Footnote { label: decode(label) })
        };
        events.push(Event { kind: Kind::Enter(container.clone()), start: at, end: at });
        if container == Container::Quote {
            events.push(Event { kind: Kind::QuotePrefix, start: at, end: after });
        }
        Some((after, events, Open { container, list: None }))
    }

    fn close_flow(&mut self, lazy: bool) {
        if let Some(flow) = self.flow.take() {
            flow.finish(&mut self.out, lazy);
        }
    }

    /// End all containers but the first `size`, before the event at `index`.
    fn exit(&mut self, size: usize, at: usize, index: usize) {
        let exits = self.stack.drain(size..).rev();
        let exits =
            exits.map(|open| Event { kind: Kind::Exit(open.container), start: at, end: at });
        self.out.events.splice(index..index, exits);
    }

    /// End containers before anything of the line that starts at `line`.
    fn exit_before(&mut self, size: usize, line: usize) {
        let before = self.out.events.iter().rposition(|event| event.start < line);
        self.exit(size, line, before.map_or(0, |at| at + 1));
    }

    fn finish(mut self, last: Option<&Range<usize>>) {
        let end = last.map_or(0, |line| line.end);
        let mut lazy = false;
        if end > 0 && self.out.source.codes[end - 1] == EOL {
            // An empty last line, which quotes do not go on in.
            lazy = self.stack.iter().any(|open| open.container == Container::Quote);
        }
        self.close_flow(lazy);
        self.exit(0, end, self.out.events.len());
    }
}

/// The start of a list item. Gives where its text starts, and its number in an ordered list.
fn list_item(
    codes: &[Code],
    start: usize,
    indent: usize,
    interrupt: bool,
    list: Option<&ListState>,
) -> Option<(usize, Option<u32>, ListState)> {
    let first = peek(codes, start);
    let mut at = start;
    let mut number = None;
    if list.map_or(is_any(first, b"*+-"), |list| is_any(list.marker, b"*+-")) {
        if list.is_some_and(|list| list.marker != first)
            || (!is(first, b'+') && thematic_break(codes, start))
        {
            return None;
        }
    } else {
        at += codes[start..].iter().take(10).take_while(|code| is_digit(**code)).count();
        let digits = at - start;
        if digits == 0 || digits > 9 || (interrupt && (digits > 1 || !is(first, b'1'))) {
            return None;
        }
        number = serialize(&codes[start..at]).parse().ok();
        let marker = peek(codes, at);
        if list.map_or(!is_any(marker, b".)"), |list| list.marker != marker) {
            return None;
        }
    }
    let marker = codes[at];
    at += 1;
    let starts_blank = blank_after(codes, at);
    if starts_blank {
        if interrupt {
            return None;
        }
    } else {
        let after = all_spaces(codes, at);
        if after == at {
            return None;
        }
        at = if after - at > 4 { at + 1 } else { after };
    }
    let size = indent + at - start + usize::from(starts_blank);
    Some((at, number, ListState { marker, size, starts_blank, further_blank: false }))
}

/// End each container before the blank lines at its end.
fn move_exits(events: &mut [Event]) {
    for index in 0..events.len() {
        if !matches!(events[index].kind, Kind::Exit(_)) {
            continue;
        }
        let mut line: Option<usize> = None;
        for other in (0..index).rev() {
            match events[other].kind {
                Kind::LineEnding | Kind::BlankLineEnding => {
                    if let Some(line) = line {
                        events[line].kind = Kind::BlankLineEnding;
                    }
                    events[other].kind = Kind::LineEnding;
                    line = Some(other);
                }
                Kind::Prefix | Kind::ItemIndent => {}
                _ => break,
            }
        }
        if let Some(line) = line {
            let at = events[line].start;
            events[index].start = at;
            events[index].end = at;
            events[line..=index].rotate_right(1);
        }
    }
}
