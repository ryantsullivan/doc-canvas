//! Web and email addresses written as plain text, after parsing: what `mdast-util-gfm-autolink-literal`
//! still turns into links in the tree.

use crate::js::is_word;
use crate::reader::is_space_or_punctuation;
use crate::reader::tree::{Link, Node, Span, Text};

type Finder = fn(&str, usize) -> Option<Found>;

/// An address in a text: `from..to` is replaced by `nodes`; without nodes it stays text.
struct Found {
    from: usize,
    to: usize,
    nodes: Option<Vec<Node>>,
}

/// Turn the addresses in all text into links, one kind after the other.
pub fn link_addresses(nodes: &mut Vec<Node>) {
    for find in [find_url as Finder, find_xmpp, find_mailto, find_email] {
        walk(nodes, find);
    }
}

fn walk(children: &mut Vec<Node>, find: Finder) {
    let mut index = 0;
    while index < children.len() {
        if let Node::Text(text) = &children[index] {
            if let Some(nodes) = replace(&text.value, find) {
                let count = nodes.len();
                children.splice(index..=index, nodes);
                index += count;
                continue;
            }
        } else if !matches!(children[index], Node::Link(_) | Node::LinkReference(_)) {
            children[index].each_children(&mut |children| walk(children, find));
        }
        index += 1;
    }
}

fn replace(value: &str, find: Finder) -> Option<Vec<Node>> {
    let mut result = Vec::new();
    let mut changed = false;
    let mut start = 0;
    let mut from = 0;
    while let Some(found) = find(value, from) {
        let Some(nodes) = found.nodes else {
            // Not an address after all: search on from the next character.
            from = found.from + 1;
            continue;
        };
        if start != found.from {
            result.push(text(&value[start..found.from]));
        }
        result.extend(nodes);
        start = found.to;
        from = found.to;
        changed = true;
    }
    if !changed {
        return None;
    }
    if start < value.len() {
        result.push(text(&value[start..]));
    }
    Some(result)
}

fn text(value: &str) -> Node {
    Node::Text(Text { value: value.into(), span: Span::default() })
}

fn link(url: String, value: &str) -> Node {
    Node::Link(Link { url, title: None, children: vec![text(value)], span: Span::default() })
}

fn is_local(byte: u8) -> bool {
    is_word(byte) || matches!(byte, b'+' | b'-' | b'.')
}

fn is_label(byte: u8) -> bool {
    is_word(byte) || byte == b'-'
}

fn run(bytes: &[u8], from: usize, test: fn(u8) -> bool) -> usize {
    from + bytes[from..].iter().take_while(|byte| test(**byte)).count()
}

/// `https://…`, `http://…` and `www.…`.
fn find_url(value: &str, from: usize) -> Option<Found> {
    let bytes = value.as_bytes();
    for at in from..bytes.len() {
        if !matches!(bytes[at], b'h' | b'H' | b'w' | b'W')
            || (at > 0 && bytes[at - 1].is_ascii_alphanumeric())
        {
            continue;
        }
        let starts = |prefix: &str| {
            bytes[at..]
                .get(..prefix.len())
                .is_some_and(|b| b.eq_ignore_ascii_case(prefix.as_bytes()))
        };
        let protocol = if starts("https://") {
            8
        } else if starts("http://") {
            7
        } else if starts("www.") {
            0
        } else {
            continue;
        };
        let domain = at + protocol;
        let first = run(bytes, domain, is_label);
        if bytes.get(first) != Some(&b'.') {
            continue;
        }
        let domain_end = run(bytes, first, |byte| is_label(byte) || byte == b'.');
        let to = run(bytes, domain_end, |byte| !matches!(byte, b'\t' | b'\n' | b'\r' | b' '));

        let allowed = value[..at].chars().next_back().is_none_or(is_space_or_punctuation);
        let starts_well = bytes[domain].is_ascii_alphanumeric();
        let nodes = (allowed && starts_well && is_domain(&value[domain..domain_end])).then(|| {
            let (url, trail) = split_url(&value[domain..to]);
            let shown = &value[at..domain + url.len()];
            let prefix = if protocol == 0 { "http://" } else { "" };
            let mut nodes = vec![link(format!("{prefix}{shown}"), shown)];
            if !trail.is_empty() {
                nodes.push(text(trail));
            }
            nodes
        });
        return Some(Found { from: at, to, nodes });
    }
    None
}

fn is_domain(domain: &str) -> bool {
    let mut parts = domain.rsplit('.');
    let ok = |part: Option<&str>| {
        part.is_none_or(|part| {
            part.is_empty()
                || (!part.contains('_') && part.bytes().any(|byte| byte.is_ascii_alphanumeric()))
        })
    };
    domain.contains('.') && ok(parts.next()) && ok(parts.next())
}

/// Take punctuation off the end of an address, but keep parens that close one inside it.
fn split_url(value: &str) -> (&str, &str) {
    let mut end = value
        .trim_end_matches(['!', '"', '&', '\'', ')', ',', '.', ':', ';', '<', '>', '?', ']', '}'])
        .len();
    let open = value[..end].matches('(').count();
    let mut closed = value[..end].matches(')').count();
    while open > closed
        && let Some(at) = value[end..].find(')')
    {
        end += at + 1;
        closed += 1;
    }
    value.split_at(end)
}

/// `name@domain` from `from`: where the `@` is, and where the domain ends.
fn address(bytes: &[u8], from: usize) -> Option<(usize, usize)> {
    let at = run(bytes, from, is_local);
    if at == from || bytes.get(at) != Some(&b'@') {
        return None;
    }
    let mut end = run(bytes, at + 1, is_label);
    if end == at + 1 {
        return None;
    }
    let first = end;
    while bytes.get(end) == Some(&b'.') {
        let next = run(bytes, end + 1, is_label);
        if next == end + 1 {
            break;
        }
        end = next;
    }
    (end > first).then_some((at, end))
}

fn ends_well(bytes: &[u8], end: usize) -> bool {
    !matches!(bytes[end - 1], b'0'..=b'9' | b'-' | b'_')
}

/// Where `prefix` starts a word from `from` on.
fn find_prefix(bytes: &[u8], prefix: &str, from: usize) -> Option<usize> {
    (from..bytes.len()).find(|at| {
        bytes[*at..].starts_with(prefix.as_bytes())
            && (*at == 0 || !(is_local(bytes[at - 1]) || bytes[at - 1] == b'@'))
    })
}

fn find_xmpp(value: &str, mut from: usize) -> Option<Found> {
    let bytes = value.as_bytes();
    while let Some(at) = find_prefix(bytes, "xmpp:", from) {
        let Some((_, end)) = address(bytes, at + 5) else {
            from = at + 1;
            continue;
        };
        let mut to = end;
        if bytes.get(to) == Some(&b'/') {
            to += 1;
            while let Some(byte) = bytes.get(to) {
                let more = bytes.get(to + 1).is_some_and(u8::is_ascii_alphanumeric);
                if is_label(*byte) || *byte == b'/' || (*byte == b'.' && more) {
                    to += 1;
                } else {
                    break;
                }
            }
        }
        let resource_ends =
            to == end || (bytes[to - 1].is_ascii_alphabetic() && bytes.get(to) != Some(&b'@'));
        let nodes = (ends_well(bytes, end) && resource_ends)
            .then(|| vec![link(value[at..to].into(), &value[at..to])]);
        return Some(Found { from: at, to, nodes });
    }
    None
}

fn find_mailto(value: &str, mut from: usize) -> Option<Found> {
    let bytes = value.as_bytes();
    while let Some(at) = find_prefix(bytes, "mailto:", from) {
        let Some((_, to)) = address(bytes, at + 7) else {
            from = at + 1;
            continue;
        };
        let nodes = ends_well(bytes, to).then(|| vec![link(value[at..to].into(), &value[at..to])]);
        return Some(Found { from: at, to, nodes });
    }
    None
}

fn find_email(value: &str, from: usize) -> Option<Found> {
    let bytes = value.as_bytes();
    let mut at = from;
    while at < bytes.len() {
        if !is_local(bytes[at]) {
            at += 1;
            continue;
        }
        let next = run(bytes, at, is_local);
        let after_protocol = ["mailto:", "xmpp:"].iter().any(|protocol| {
            value.as_bytes()[..at].strip_suffix(protocol.as_bytes()).is_some_and(|before| {
                before.last().is_none_or(|byte| !byte.is_ascii_alphanumeric() && *byte != b'@')
            })
        });
        if (at > 0 && is_local(bytes[at - 1])) || after_protocol {
            at = next;
            continue;
        }
        let Some((_, to)) = address(bytes, at) else {
            at = next;
            continue;
        };
        let nodes = ends_well(bytes, to)
            .then(|| vec![link(format!("mailto:{}", &value[at..to]), &value[at..to])]);
        return Some(Found { from: at, to, nodes });
    }
    None
}
