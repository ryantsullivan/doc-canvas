//! Which nodes can follow each other in a node. It follows `content.js` of `prosemirror-model`: a
//! content expression, such as `paragraph block*`, becomes a table of states.

use crate::fragment::Fragment;
use crate::node::Node;
use crate::schema::{NodeType, schema};
use std::collections::HashMap;

#[derive(Debug, Default)]
pub(crate) struct Matches {
    states: Vec<State>,
}

#[derive(Debug)]
struct State {
    /// The node can end here.
    is_end: bool,
    /// The kinds of node that can follow, and the state after each.
    next: Vec<(usize, usize)>,
}

/// A place in the content of a node: what is before it decides what can follow.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Match(usize);

impl NodeType {
    /// The start of its content.
    pub(crate) fn content(&self) -> Match {
        Match(self.start)
    }

    /// Whether the content of both starts in a way that can be joined.
    pub(crate) fn is_compatible(&self, other: &NodeType) -> bool {
        let starts =
            |kind: usize| other.content().state().next.iter().any(|(next, _)| *next == kind);
        self == other || self.content().state().next.iter().any(|(kind, _)| starts(*kind))
    }

    pub fn is_valid_content(&self, content: &Fragment) -> bool {
        self.content().after_all(content.nodes()).is_some_and(Match::is_end)
            && content.nodes().iter().all(|node| self.allows_marks_of(node))
    }

    pub(crate) fn allows_marks_of(&self, node: &Node) -> bool {
        self.allows_marks || node.marks().is_empty()
    }
}

impl Match {
    fn state(self) -> &'static State {
        &schema().matches.states[self.0]
    }

    pub(crate) fn is_end(self) -> bool {
        self.state().is_end
    }

    pub(crate) fn after(self, kind: &NodeType) -> Option<Match> {
        let next = self.state().next.iter().find(|(id, _)| *id == kind.id);
        next.map(|(_, state)| Match(*state))
    }

    pub(crate) fn after_all(self, nodes: &[Node]) -> Option<Match> {
        nodes.iter().try_fold(self, |at, node| at.after(node.kind()))
    }

    /// The nodes to put here so that `after` can follow, and with `to_end`, so that the node can end
    /// after that.
    pub(crate) fn fill_before(self, after: &[Node], to_end: bool) -> Option<Fragment> {
        fn search(
            at: Match,
            after: &[Node],
            to_end: bool,
            seen: &mut Vec<Match>,
            kinds: &mut Vec<usize>,
        ) -> bool {
            if at.after_all(after).is_some_and(|end| !to_end || end.is_end()) {
                return true;
            }
            for (kind, next) in &at.state().next {
                let next = Match(*next);
                if schema().nodes[*kind].is_text() || seen.contains(&next) {
                    continue;
                }
                seen.push(next);
                kinds.push(*kind);
                if search(next, after, to_end, seen, kinds) {
                    return true;
                }
                kinds.pop();
            }
            false
        }
        let mut kinds = Vec::new();
        if !search(self, after, to_end, &mut vec![self], &mut kinds) {
            return None;
        }
        let nodes = kinds.into_iter().filter_map(|kind| Node::filled(&schema().nodes[kind]));
        Some(Fragment::new(nodes.collect()))
    }

    /// The nodes to put around `target` for it to fit here, from the outside in.
    pub(crate) fn wrapping(self, target: &NodeType) -> Option<Vec<&'static NodeType>> {
        // What is tried: a place, the node it is the start of, and the one around that.
        let mut tried: Vec<(Match, Option<usize>, usize)> = vec![(self, None, 0)];
        let mut at = 0;
        while let Some((place, kind, _)) = tried.get(at).copied() {
            if place.after(target).is_some() {
                let mut around = Vec::new();
                let mut inner = at;
                while let (_, Some(kind), outer) = tried[inner] {
                    around.push(&schema().nodes[kind]);
                    inner = outer;
                }
                around.reverse();
                return Some(around);
            }
            for (id, next) in &place.state().next {
                let next_kind = &schema().nodes[*id];
                let is_seen = tried.iter().any(|(_, kind, _)| *kind == Some(*id));
                if !next_kind.is_leaf && !is_seen && (kind.is_none() || Match(*next).is_end()) {
                    tried.push((next_kind.content(), Some(*id), at));
                }
            }
            at += 1;
        }
        None
    }
}

/* ---- reading a content expression ---- */

enum Expression {
    Kind(usize),
    Choice(Vec<Expression>),
    Sequence(Vec<Expression>),
    /// Any number of times, and at least once when `true`.
    Repeat(Box<Expression>, bool),
}

struct Edge {
    kind: Option<usize>,
    to: usize,
}

impl Matches {
    /// The kind that comes first in a node.
    pub(crate) fn first(&self, start: usize) -> Option<usize> {
        self.states[start].next.first().map(|(kind, _)| *kind)
    }

    /// Add the states of an expression; gives the first.
    pub(crate) fn parse(&mut self, source: &str, nodes: &[NodeType]) -> usize {
        if source.is_empty() {
            self.states.push(State { is_end: true, next: Vec::new() });
            return self.states.len() - 1;
        }
        let mut tokens = tokens(source);
        tokens.reverse();
        let expression = choice(&mut tokens, nodes);
        let mut edges: Vec<Vec<Edge>> = vec![Vec::new()];
        let open = compile(&mut edges, &expression, 0);
        edges.push(Vec::new());
        connect(&mut edges, open);
        let start = without_kind(&edges, 0);
        self.explore(&edges, start, &mut HashMap::new())
    }

    fn explore(
        &mut self,
        edges: &[Vec<Edge>],
        places: Vec<usize>,
        known: &mut HashMap<Vec<usize>, usize>,
    ) -> usize {
        let mut out: Vec<(usize, Vec<usize>)> = Vec::new();
        for edge in places.iter().flat_map(|place| &edges[*place]) {
            let Some(kind) = edge.kind else { continue };
            for place in without_kind(edges, edge.to) {
                match out.iter_mut().find(|(other, _)| *other == kind) {
                    Some((_, places)) if places.contains(&place) => {}
                    Some((_, places)) => places.push(place),
                    None => out.push((kind, vec![place])),
                }
            }
        }
        let state = self.states.len();
        self.states.push(State { is_end: places.contains(&(edges.len() - 1)), next: Vec::new() });
        known.insert(places, state);
        for (kind, mut places) in out {
            places.sort_by(|a, b| b.cmp(a));
            let next = match known.get(&places) {
                Some(next) => *next,
                None => self.explore(edges, places, known),
            };
            self.states[state].next.push((kind, next));
        }
        state
    }
}

fn tokens(source: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let mut rest = source.trim_start();
    while let Some(first) = rest.chars().next() {
        let size = if first.is_alphanumeric() {
            rest.find(|char: char| !char.is_alphanumeric()).unwrap_or(rest.len())
        } else {
            first.len_utf8()
        };
        let (token, after) = rest.split_at(size);
        tokens.push(token);
        rest = after.trim_start();
    }
    tokens
}

fn one_or(mut list: Vec<Expression>, many: fn(Vec<Expression>) -> Expression) -> Expression {
    if list.len() == 1 { list.remove(0) } else { many(list) }
}

/// `tokens` has the next one last.
fn choice(tokens: &mut Vec<&str>, nodes: &[NodeType]) -> Expression {
    let mut list = vec![sequence(tokens, nodes)];
    while tokens.pop_if(|token| *token == "|").is_some() {
        list.push(sequence(tokens, nodes));
    }
    one_or(list, Expression::Choice)
}

fn sequence(tokens: &mut Vec<&str>, nodes: &[NodeType]) -> Expression {
    let mut list = Vec::new();
    while let Some(token) = tokens.pop_if(|token| !matches!(*token, ")" | "|")) {
        let mut expression = if token == "(" {
            let inner = choice(tokens, nodes);
            tokens.pop_if(|token| *token == ")");
            inner
        } else if let Some(node) = nodes.iter().find(|node| node.name == token) {
            Expression::Kind(node.id)
        } else {
            let group = nodes.iter().filter(|node| node.groups.iter().any(|group| group == token));
            let group: Vec<_> = group.map(|node| Expression::Kind(node.id)).collect();
            assert!(!group.is_empty(), "the schema has no {token:?}");
            one_or(group, Expression::Choice)
        };
        while let Some(token) = tokens.pop_if(|token| matches!(*token, "+" | "*")) {
            expression = Expression::Repeat(Box::new(expression), token == "+");
        }
        list.push(expression);
    }
    one_or(list, Expression::Sequence)
}

/// An edge whose end is not known yet: its place, and its number there.
type Open = (usize, usize);

fn edge(edges: &mut [Vec<Edge>], from: usize, kind: Option<usize>) -> Open {
    edges[from].push(Edge { kind, to: 0 });
    (from, edges[from].len() - 1)
}

/// Let open edges end at the last place.
fn connect(edges: &mut [Vec<Edge>], open: Vec<Open>) {
    let to = edges.len() - 1;
    connect_to(edges, open, to);
}

fn connect_to(edges: &mut [Vec<Edge>], open: Vec<Open>, to: usize) {
    for (place, index) in open {
        edges[place][index].to = to;
    }
}

fn compile(edges: &mut Vec<Vec<Edge>>, expression: &Expression, from: usize) -> Vec<Open> {
    match expression {
        Expression::Kind(kind) => vec![edge(edges, from, Some(*kind))],
        Expression::Choice(list) => {
            let mut open = Vec::new();
            for expression in list {
                open.extend(compile(edges, expression, from));
            }
            open
        }
        Expression::Sequence(list) => {
            let mut from = from;
            let mut open = Vec::new();
            for (index, expression) in list.iter().enumerate() {
                if index > 0 {
                    edges.push(Vec::new());
                    connect(edges, std::mem::take(&mut open));
                    from = edges.len() - 1;
                }
                open = compile(edges, expression, from);
            }
            open
        }
        Expression::Repeat(expression, at_least_once) => {
            edges.push(Vec::new());
            let again = edges.len() - 1;
            if *at_least_once {
                let open = compile(edges, expression, from);
                connect_to(edges, open, again);
            } else {
                let open = edge(edges, from, None);
                connect_to(edges, vec![open], again);
            }
            let open = compile(edges, expression, again);
            connect_to(edges, open, again);
            vec![edge(edges, again, None)]
        }
    }
}

/// The places that can be reached from `place` without a node, the last first.
fn without_kind(edges: &[Vec<Edge>], place: usize) -> Vec<usize> {
    fn scan(edges: &[Vec<Edge>], place: usize, found: &mut Vec<usize>) {
        if let [Edge { kind: None, to }] = edges[place][..] {
            return scan(edges, to, found);
        }
        found.push(place);
        for edge in &edges[place] {
            if edge.kind.is_none() && !found.contains(&edge.to) {
                scan(edges, edge.to, found);
            }
        }
    }
    let mut found = Vec::new();
    scan(edges, place, &mut found);
    found.sort_by(|a, b| b.cmp(a));
    found
}
