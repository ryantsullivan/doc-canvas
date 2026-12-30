//! Blocks and their text to a tree.

use super::Definitions;
use super::document::document;
use super::flow::{Block, Container, Directive, Event, Kind};
use super::source::Source;
use super::text::{Place, text};
use super::tree::{self, DirectiveKind, Node, Span};
use crate::nesting::Nesting;
use std::ops::Range;
use std::rc::Rc;

/// Read the file. The definitions known to a text are those of the containers read so far: the
/// text of a directive's lines comes after all text outside of it.
pub fn build(source: &Source, nesting: &Rc<Nesting>) -> Vec<Node> {
    let (links, footnotes) = Default::default();
    let mut reader =
        Reader { source, definitions: Definitions { nesting: nesting.clone(), links, footnotes } };
    let starts = source.lines.iter().copied();
    let ends = source.lines.iter().skip(1).copied().chain([source.codes.len()]);
    let lines: Vec<_> = starts.zip(ends).map(|(start, end)| start..end).collect();
    let lines =
        if lines.last().is_some_and(Range::is_empty) { &lines[..lines.len() - 1] } else { &lines };
    let mut events = document(source, &mut reader.definitions, lines);
    let mut level = vec![&mut events];
    let mut depth = 0;
    while !level.is_empty() {
        depth += 1;
        if !nesting.allows(depth) {
            return Vec::new();
        }
        for events in &mut level {
            reader.read_texts(events);
        }
        for events in &mut level {
            for event in events.iter_mut() {
                if let Kind::Block(block) = &mut event.kind {
                    block.for_each_text(&mut |nodes| reader.read_labels(nodes, false));
                }
            }
        }
        level = level
            .into_iter()
            .flat_map(|events| events.iter_mut())
            .filter_map(|event| match &mut event.kind {
                Kind::Block(Block::Directive(directive)) if !directive.events.is_empty() => {
                    Some(&mut directive.events)
                }
                _ => None,
            })
            .collect();
    }
    let mut flat = Vec::new();
    flatten(events, &mut flat);
    let mut tree = Tree { source, open: vec![Open::default()] };
    for item in prepare_lists(flat) {
        tree.add(item);
        if !nesting.allows(tree.open.len()) {
            return Vec::new();
        }
    }
    tree.open.pop().map(|root| root.children).unwrap_or_default()
}

struct Reader<'a> {
    source: &'a Source,
    definitions: Definitions,
}

impl Reader<'_> {
    /// Read the text of the blocks, and the blocks in directives.
    fn read_texts(&mut self, events: &mut [Event]) {
        for event in events {
            let span =
                Span { start: self.source.byte(event.start), end: self.source.byte(event.end) };
            let Kind::Block(block) = &mut event.kind else {
                continue;
            };
            let node = match block {
                Block::Done(_) | Block::Item(..) => continue,
                Block::Paragraph(lines, task) => {
                    let place = Place { task: *task, ..Place::default() };
                    let (children, checked) = text(self.source, &self.definitions, lines, place);
                    let node = Node::Paragraph(tree::Parent { children, span });
                    *block = Block::Item(node, checked);
                    continue;
                }
                Block::Heading(depth, lines, start) => {
                    let start = start.map_or(span.start, |start| self.source.byte(start));
                    let span = Span { start, ..span };
                    let children = self.text(lines, Place::default());
                    Node::Heading(tree::Heading { depth: *depth, children, span })
                }
                Block::Table(align, rows) => {
                    let place = Place { table: true, ..Place::default() };
                    let mut cell =
                        |cell: &Range<usize>| self.text(std::slice::from_ref(cell), place);
                    let rows = rows.iter().map(|row| row.iter().map(&mut cell).collect()).collect();
                    Node::Table(tree::Table { align: std::mem::take(align), rows, span })
                }
                Block::Directive(directive) => {
                    if let Some(label) = &directive.label {
                        let place = Place { label: true, ..Place::default() };
                        directive.text = self.text(std::slice::from_ref(label), place);
                    }
                    if let Some(lines) = directive.lines.as_ref().filter(|lines| !lines.is_empty())
                    {
                        directive.events = document(self.source, &mut self.definitions, lines);
                    }
                    continue;
                }
            };
            *block = Block::Done(node);
        }
    }

    fn text(&self, lines: &[Range<usize>], place: Place) -> Vec<Node> {
        text(self.source, &self.definitions, lines, place).0
    }

    /// Read the labels of directives in text.
    fn read_labels(&self, nodes: &mut [Node], table: bool) {
        for node in nodes {
            if let Node::Directive(directive) = node
                && !directive.label.is_empty()
            {
                let label = std::mem::take(&mut directive.label);
                directive.children = self.text(&label, Place { label: true, table, task: false });
            }
            let table = table || matches!(node, Node::Table(_));
            node.each_children(&mut |children| {
                self.definitions.nesting.deeper(|| self.read_labels(children, table));
            });
            if let Node::Image(image) | Node::ImageReference(image) = node {
                image.label.drain(..).for_each(|node| node.push_text(&mut image.alt));
            }
        }
    }
}

impl Block {
    fn for_each_text(&mut self, act: &mut dyn FnMut(&mut [Node])) {
        match self {
            Block::Done(node) | Block::Item(node, _) => act(std::slice::from_mut(node)),
            Block::Directive(directive) => act(&mut directive.text),
            _ => {}
        }
    }
}

/// A block, or the start or end of what holds blocks.
enum Item {
    Event(Event),
    EnterDirective(Directive),
    ExitDirective(Range<usize>),
}

impl Item {
    fn kind(&self) -> Option<&Kind> {
        if let Item::Event(event) = self { Some(&event.kind) } else { None }
    }
}

/// Put the blocks in directives between the blocks around them.
fn flatten(events: Vec<Event>, items: &mut Vec<Item>) {
    for mut event in events {
        if let Kind::Block(Block::Directive(directive)) = &mut event.kind {
            let inside = std::mem::take(&mut directive.events);
            let Kind::Block(Block::Directive(directive)) = event.kind else { continue };
            items.push(Item::EnterDirective(directive));
            flatten(inside, items);
            items.push(Item::ExitDirective(event.start..event.end));
        } else {
            items.push(Item::Event(event));
        }
    }
}

/// Add the items of lists, and find which lists and items have blank lines in them.
fn prepare_lists(items: Vec<Item>) -> Vec<Item> {
    let mut lists = Vec::new();
    let mut prepared = Vec::with_capacity(items.len());
    for item in items {
        let kind = item.kind();
        let starts = matches!(kind, Some(Kind::Enter(Container::List { .. })));
        let ends = matches!(kind, Some(Kind::Exit(Container::List { .. })));
        prepared.push(item);
        if starts {
            lists.push(prepared.len() - 1);
        } else if ends && let Some(start) = lists.pop() {
            prepare_list(&mut prepared, start);
        }
    }
    prepared
}

fn prepare_list(items: &mut Vec<Item>, start: usize) {
    let mut depth = 0;
    let mut list_spread = false;
    // The open item: the index of its start, and of its first blank line.
    let mut open: Option<usize> = None;
    let mut first_blank = None;
    let mut at_marker = false;
    // The starts and ends of items to add, by where they go.
    let mut edges: Vec<(usize, Container, bool)> = Vec::new();
    for index in start..items.len() {
        let mut ends = false;
        match items[index].kind() {
            Some(Kind::Enter(Container::List { .. } | Container::Quote)) => {
                depth += 1;
                at_marker = false;
            }
            Some(Kind::Exit(container @ (Container::List { .. } | Container::Quote))) => {
                depth -= 1;
                at_marker = false;
                ends = depth == 0 && matches!(container, Container::List { .. });
            }
            Some(Kind::BlankLineEnding) => {
                if open.is_some() && !at_marker && depth == 1 && first_blank.is_none() {
                    first_blank = Some(index);
                }
                at_marker = false;
            }
            Some(Kind::Prefix | Kind::ItemPrefix { .. }) => {}
            _ => at_marker = false,
        }
        let marker = depth == 1 && matches!(items[index].kind(), Some(Kind::ItemPrefix { .. }));
        if !marker && !ends {
            continue;
        }
        if let Some(edge) = open {
            let mut line: Option<usize> = None;
            for tail in (0..index).rev() {
                let Item::Event(event) = &mut items[tail] else { break };
                match event.kind {
                    Kind::LineEnding | Kind::BlankLineEnding => {
                        event.kind = Kind::LineEnding;
                        if let Some(line) = line
                            && let Item::Event(event) = &mut items[line]
                        {
                            event.kind = Kind::BlankLineEnding;
                            list_spread = true;
                        }
                        line = Some(tail);
                    }
                    Kind::Prefix | Kind::QuotePrefix | Kind::ItemIndent => {}
                    _ => break,
                }
            }
            let spread = first_blank.is_some_and(|blank| line.is_none_or(|line| blank < line));
            if let Container::Item { spread: item } = &mut edges[edge].1 {
                *item = spread;
            }
            edges.push((line.unwrap_or(index), Container::Item { spread }, false));
        }
        if marker {
            open = Some(edges.len());
            edges.push((index, Container::Item { spread: false }, true));
            first_blank = None;
            at_marker = true;
        }
    }
    if let Item::Event(event) = &mut items[start]
        && let Kind::Enter(Container::List { spread, .. }) = &mut event.kind
    {
        *spread = list_spread;
    }
    let mut edges = edges.into_iter().peekable();
    let rest = items.split_off(start);
    for (index, item) in (start..).zip(rest) {
        while let Some((_, item, enters)) = edges.next_if(|(at, ..)| *at == index) {
            let kind = if enters { Kind::Enter(item) } else { Kind::Exit(item) };
            items.push(Item::Event(Event { kind, start: 0, end: 0 }));
        }
        items.push(item);
    }
}

/// A node that is not finished.
#[derive(Default)]
struct Open {
    container: Option<Container>,
    children: Vec<Node>,
    items: Vec<tree::ListItem>,
    /// The number of the first item.
    number: Option<u32>,
    checked: Option<bool>,
    start: usize,
    directive: Option<Directive>,
}

struct Tree<'a> {
    source: &'a Source,
    open: Vec<Open>,
}

impl Tree<'_> {
    fn add(&mut self, item: Item) {
        let event = match item {
            Item::Event(event) => event,
            Item::EnterDirective(directive) => {
                self.open.push(Open { directive: Some(directive), ..Open::default() });
                return;
            }
            Item::ExitDirective(range) => {
                let span =
                    Span { start: self.source.byte(range.start), end: self.source.byte(range.end) };
                self.close_directive(span);
                return;
            }
        };
        match event.kind {
            Kind::Enter(container) => {
                let container = Some(container);
                self.open.push(Open { container, start: event.start, ..Open::default() });
            }
            Kind::Exit(_) => self.close(event.end),
            Kind::ItemPrefix { number } => {
                // It is in the item, which is in the list.
                if let [.., list, _] = &mut self.open[..]
                    && list.items.is_empty()
                {
                    list.number = number;
                }
            }
            Kind::Block(Block::Item(mut node, checked)) => {
                if let Some(open) = self.open.last_mut() {
                    // One after the list, in the same run of blocks as its empty first item, can
                    // have a box too, which is then dropped.
                    if checked.is_some() && matches!(open.container, Some(Container::Item { .. })) {
                        open.checked = checked;
                        skip_space_after_check(&mut node);
                    }
                    open.children.push(node);
                }
            }
            Kind::Block(Block::Done(node)) => self.push(node),
            _ => {}
        }
    }

    fn push(&mut self, node: Node) {
        if let Some(open) = self.open.last_mut() {
            open.children.push(node);
        }
    }

    fn close(&mut self, end: usize) {
        let Some(open) = self.open.pop() else { return };
        let Open { container: Some(container), children, items, number, checked, start, .. } = open
        else {
            return;
        };
        let span = Span { start: self.source.byte(start), end: self.source.byte(end) };
        let node = match container {
            Container::Item { spread } => {
                if let Some(list) = self.open.last_mut() {
                    list.items.push(tree::ListItem { spread, checked, children });
                }
                return;
            }
            Container::List { ordered, spread } => {
                Node::List(tree::List { ordered, start: number, spread, items, span })
            }
            Container::Quote => Node::Blockquote(tree::Parent { children, span }),
            Container::Footnote { label } => {
                Node::Footnote(tree::Footnote { label, children, span })
            }
        };
        self.push(node);
    }

    fn close_directive(&mut self, span: Span) {
        let Some(Open { mut children, directive: Some(directive), .. }) = self.open.pop() else {
            return;
        };
        let kind = if directive.lines.is_some() {
            if directive.label.is_some() {
                // The label is a paragraph before the others.
                let label = tree::Parent { children: directive.text, span: Span::default() };
                children.insert(0, Node::Paragraph(label));
            }
            DirectiveKind::Container
        } else {
            children = directive.text;
            DirectiveKind::Leaf
        };
        self.push(Node::Directive(tree::Directive {
            kind,
            name: directive.name,
            attributes: directive.attributes,
            label: Vec::new(),
            children,
            span,
        }));
    }
}

/// The space between a check box and the text after it.
fn skip_space_after_check(node: &mut Node) {
    if let Node::Paragraph(paragraph) = node
        && let Some(Node::Text(text)) = paragraph.children.first_mut()
        && !text.value.is_empty()
    {
        text.value.remove(0);
        text.span.start += 1;
        if text.value.is_empty() {
            paragraph.children.remove(0);
        }
    }
}
