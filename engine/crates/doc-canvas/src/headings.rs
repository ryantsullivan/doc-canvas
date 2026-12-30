//! The headings of a document with the anchors that links use, and the text under each of them.

use std::collections::{HashMap, HashSet};

use canvas_engine::{Passage, Place};
use doc_markdown::Node;
use unicode_normalization::char::is_combining_mark;

/// The anchor of a heading as the git host makes it: lower case, punctuation dropped, spaces to
/// hyphens. The same as `slugify` in `packages/export/src/walk.ts`.
fn slug(text: &str) -> String {
    // Letters in a circle or a square count as letters elsewhere, but they are symbols.
    let is_symbol = |c: char| matches!(c, 'Ⓐ'..='ⓩ' | '\u{1f130}'..='\u{1f189}');
    let is_joiner =
        |c: char| matches!(c, '_' | '‿' | '⁀' | '⁔' | '︳' | '︴' | '﹍'..='﹏' | '\u{ff3f}');
    let is_kept = |c: &char| {
        (c.is_alphanumeric() && !is_symbol(*c))
            || is_combining_mark(*c)
            || is_joiner(*c)
            || *c == '-'
    };
    let lower = text.to_lowercase();
    lower.chars().map(|c| if c == ' ' { '-' } else { c }).filter(is_kept).collect()
}

/// The named references that the page reads in HTML, as in `packages/export/src/sanitize.ts`.
#[rustfmt::skip]
const NAMED: [(&str, char); 44] = [
    ("amp", '&'), ("lt", '<'), ("gt", '>'), ("quot", '"'), ("apos", '\''), ("nbsp", '\u{a0}'),
    ("copy", '©'), ("reg", '®'), ("trade", '™'), ("mdash", '—'), ("ndash", '–'), ("hellip", '…'),
    ("middot", '·'), ("bull", '•'), ("lsquo", '‘'), ("rsquo", '’'), ("ldquo", '“'), ("rdquo", '”'),
    ("laquo", '«'), ("raquo", '»'), ("larr", '←'), ("rarr", '→'), ("uarr", '↑'), ("darr", '↓'),
    ("harr", '↔'), ("deg", '°'), ("times", '×'), ("divide", '÷'), ("plusmn", '±'), ("minus", '−'),
    ("ne", '≠'), ("le", '≤'), ("ge", '≥'), ("euro", '€'), ("pound", '£'), ("yen", '¥'),
    ("cent", '¢'), ("sect", '§'), ("para", '¶'), ("dagger", '†'), ("Dagger", '‡'),
    ("ensp", '\u{2002}'), ("emsp", '\u{2003}'), ("thinsp", '\u{2009}'),
];

/// One reference's character, from what is between its `&` and its `;`.
fn referred(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16),
            None => number.parse(),
        };
        return code.ok().filter(|code| *code > 0).and_then(char::from_u32);
    }
    let named = |name: &str| NAMED.iter().find(|(known, _)| *known == name).map(|(_, c)| *c);
    named(name).or_else(|| named(&name.to_ascii_lowercase()))
}

/// Text of HTML with its references read. One that is not known stays as it is written.
fn unescaped(text: &str) -> String {
    let (mut out, mut rest) = (String::new(), text);
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        let end = rest.bytes().take(33).position(|b| b == b';');
        match end.and_then(|end| Some((end, referred(&rest[..end])?))) {
            Some((end, c)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => out.push('&'),
        }
    }
    out + rest
}

/// Whether a tag starts at `at`, which is a `<`: a letter follows, or a `/` and a letter.
fn is_tag(html: &str, at: usize) -> bool {
    let after = &html[at + 1..];
    after.strip_prefix('/').unwrap_or(after).starts_with(|c: char| c.is_ascii_alphabetic())
}

/// Where the tag that starts at `at` ends: past the first `>` that is outside a quoted value.
fn tag_end(html: &str, at: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut k = at + 1;
    while k < bytes.len() {
        match bytes[k] {
            b'>' => return Some(k + 1),
            b'=' => {
                k += 1 + bytes[k + 1..].iter().take_while(|b| b.is_ascii_whitespace()).count();
                if let Some(quote @ (b'"' | b'\'')) = bytes.get(k) {
                    k += 2 + bytes[k + 1..].iter().position(|b| b == quote)?;
                }
            }
            _ => k += 1,
        }
    }
    None
}

/// The name of a tag in lower case, and whether it closes.
fn tag_name(tag: &str) -> (String, bool) {
    let inside = tag[1..].strip_prefix('/');
    let is_part = |c: &char| c.is_ascii_alphanumeric() || *c == '-';
    let name = inside.unwrap_or(&tag[1..]).chars().take_while(is_part);
    (name.collect::<String>().to_ascii_lowercase(), inside.is_some())
}

/// HTML without what a reader never sees: comments, and the bodies of scripts and styles.
fn cleaned(html: &str) -> String {
    let (mut out, mut last, mut from) = (String::new(), 0, 0);
    while let Some(at) = html[from..].find('<').map(|i| from + i) {
        let hidden = if html[at..].starts_with("<!--") {
            // `<!-->` closes at once, and `--!>` closes too.
            let ends = html[at + 2..].match_indices("--").map(|(i, _)| at + 2 + i + 2);
            let end = |i: usize| match html.as_bytes()[i..] {
                [b'>', ..] => Some(i + 1),
                [b'!', b'>', ..] => Some(i + 2),
                _ => None,
            };
            // The dashes of `--->` overlap, so the last two of them count.
            let ends =
                ends.flat_map(|i| [end(i), end(i + 1).filter(|_| html[i..].starts_with('-'))]);
            Some(ends.flatten().next().unwrap_or(html.len()))
        } else if is_tag(html, at) {
            let Some(end) = tag_end(html, at) else { break };
            from = end;
            match tag_name(&html[at..end]) {
                (name, false) if name == "script" || name == "style" => {
                    let closers = html[end..].match_indices("</").map(|(i, _)| end + i);
                    let mut closers = closers.filter(|i| tag_name_is(&html[*i + 2..], &name));
                    Some(closers.find_map(|i| closed(html, i)).unwrap_or(html.len()))
                }
                _ => None,
            }
        } else {
            from = at + 1;
            None
        };
        if let Some(end) = hidden {
            out.push_str(&html[last..at]);
            (last, from) = (end, end);
        }
    }
    out + &html[last..]
}

fn tag_name_is(text: &str, name: &str) -> bool {
    text.get(..name.len()).is_some_and(|start| start.eq_ignore_ascii_case(name))
        && text[name.len()..].starts_with(|c: char| c.is_ascii_whitespace() || c == '/' || c == '>')
}

/// Where the closing tag at `at` ends, when no other tag starts before that.
fn closed(html: &str, at: usize) -> Option<usize> {
    let end = at + 2 + html[at + 2..].find(['<', '>'])?;
    html[end..].starts_with('>').then_some(end + 1)
}

/// HTML in pieces, each a run of text or one whole tag. A tag that never ends is text.
fn pieces(html: &str) -> Vec<(bool, &str)> {
    let (mut out, mut last, mut from) = (Vec::new(), 0, 0);
    while let Some(at) = html[from..].find('<').map(|i| from + i) {
        if !is_tag(html, at) {
            from = at + 1;
            continue;
        }
        let Some(end) = tag_end(html, at) else { break };
        if last < at {
            out.push((false, &html[last..at]));
        }
        out.push((true, &html[at..end]));
        (last, from) = (end, end);
    }
    if last < html.len() {
        out.push((false, &html[last..]));
    }
    out
}

fn outside_tags(html: &str) -> String {
    let html = cleaned(html);
    pieces(&html).into_iter().filter(|(tag, _)| !tag).map(|(_, text)| text).collect()
}

/// Tags that stay within a line, so that the words on both sides of one can be a single word.
const IN_LINE: [&str; 20] = [
    "a", "abbr", "b", "bdi", "bdo", "cite", "code", "del", "em", "i", "ins", "kbd", "mark", "s",
    "small", "span", "strong", "sub", "sup", "u",
];

/// A part of an HTML block.
#[derive(Debug, PartialEq)]
enum Part {
    Heading(String),
    Text(String),
}

/// The headings of an HTML block and the text between them. The headings are those of
/// `htmlHeadings` in `packages/export/src/sanitize.ts`: each one that is closed.
fn parts(html: &str) -> Vec<Part> {
    let html = cleaned(html);
    let pieces = pieces(&html);
    let level = |(tag, text): &(bool, &str)| {
        let (name, closes) = if *tag { tag_name(text) } else { Default::default() };
        matches!(name.as_bytes(), [b'h', b'1'..=b'6']).then(|| (name.as_bytes()[1], closes))
    };
    // The next closing tag of each level, for each piece.
    let mut next: HashMap<u8, usize> = HashMap::new();
    let mut ends = vec![None; pieces.len()];
    for (i, piece) in pieces.iter().enumerate().rev() {
        match level(piece) {
            Some((level, true)) => _ = next.insert(level, i),
            Some((level, false)) => ends[i] = next.get(&level).copied(),
            None => {}
        }
    }
    let (mut out, mut text, mut i) = (Vec::new(), String::new(), 0);
    while i < pieces.len() {
        let (tag, piece) = pieces[i];
        if let Some(end) = ends[i] {
            out.push(Part::Text(std::mem::take(&mut text)));
            let words = pieces[i..end].iter().filter(|(tag, _)| !tag).map(|(_, text)| *text);
            out.push(Part::Heading(unescaped(&words.collect::<String>()).trim().to_string()));
            i = end;
        } else if !tag {
            text.push_str(&unescaped(piece));
        } else if !IN_LINE.contains(&tag_name(piece).0.as_str()) {
            text.push('\n');
        }
        i += 1;
    }
    out.push(Part::Text(text));
    out
}

/// A piece of raw Markdown as it reads: an image adds nothing, and a link adds its words.
fn read_raw(source: &str) -> String {
    let (mut out, mut rest) = (String::new(), source);
    while let Some(open) = rest.find('[') {
        let is_image = rest[..open].ends_with('!');
        out.push_str(&rest[..open - usize::from(is_image)]);
        let Some(close) = rest[open..].find(']').map(|at| open + at) else {
            return out + &rest[open..];
        };
        if !is_image {
            out.push_str(&rest[open + 1..close]);
        }
        rest = &rest[close + 1..];
        let target =
            [('[', ']'), ('(', ')')].into_iter().filter(|(from, _)| rest.starts_with(*from));
        for (_, to) in target.filter(|(from, _)| is_image || *from == '[').take(1) {
            rest = rest.find(to).map_or(rest, |at| &rest[at + 1..]);
        }
    }
    out + rest
}

/// The anchors of headings, as links and the exports have them (`headingSlugs`). The second heading with
/// the same words has `-1` after it.
#[derive(Default)]
pub(crate) struct Slugs {
    taken: HashSet<String>,
    /// The footnotes in the order they are first named, since the git host shows their numbers.
    notes: Vec<String>,
}

impl Slugs {
    fn number(&mut self, node: &Node) -> String {
        let label = node.attr_text("label").to_lowercase();
        let label = label.split_whitespace().collect::<Vec<_>>().join(" ");
        let at = self.notes.iter().position(|note| *note == label).unwrap_or_else(|| {
            self.notes.push(label);
            self.notes.len() - 1
        });
        (at + 1).to_string()
    }

    /// The words in a line as they read, with the number of a footnote. Every line of a document has to
    /// be read in order for that number to be right.
    fn line(&mut self, node: &Node) -> String {
        match node.kind.as_str() {
            "text" => node.text.clone().unwrap_or_default(),
            "hardBreak" => "\n".into(),
            "inlineMath" => node.attr_text("latex"),
            "footnoteRef" => self.number(node),
            "rawInline" if node.attr_text("format") == "html" => {
                outside_tags(&node.attr_text("source"))
            }
            "rawInline" => read_raw(&node.attr_text("source")),
            _ => node.content.iter().map(|inside| self.line(inside)).collect(),
        }
    }

    fn next(&mut self, words: &str) -> String {
        let base = slug(words);
        let mut at = base.clone();
        let mut n = 0;
        while !self.taken.insert(at.clone()) {
            n += 1;
            at = format!("{base}-{n}");
        }
        at
    }

    /// Goes past a block, of which every one has to be seen in order, and gives the anchor of a heading.
    /// Headings in raw HTML take their anchors too.
    pub(crate) fn see(&mut self, block: &Node) -> Option<String> {
        if block.kind == "heading" {
            let words = self.line(block);
            return Some(self.next(&words));
        }
        if block.kind == "footnoteRef" {
            self.number(block);
        }
        if block.kind == "rawBlock" && block.attr_text("format") == "html" {
            for part in parts(&block.attr_text("source")) {
                if let Part::Heading(words) = part {
                    self.next(&words);
                }
            }
        }
        None
    }
}

/// Goes through a document once, from its start to its end.
#[derive(Default)]
struct Reading {
    slugs: Slugs,
    found: Vec<Passage>,
}

impl Reading {
    fn line(&mut self, node: &Node) -> String {
        self.slugs.line(node)
    }

    /// Begin the text under a heading.
    fn heading(&mut self, words: &str) {
        let at = self.slugs.next(words);
        let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
        self.found.push(Passage { place: Place { at, words: words.clone() }, text: words });
    }

    fn text(&mut self, text: &str) {
        if text.trim().is_empty() {
            return;
        }
        if self.found.is_empty() {
            self.found.push(Passage::default());
        }
        if let Some(section) = self.found.last_mut() {
            if !section.text.is_empty() {
                section.text.push('\n');
            }
            section.text.push_str(text);
        }
    }

    fn block(&mut self, node: &Node) {
        match node.kind.as_str() {
            "heading" => {
                let words = self.line(node);
                self.heading(&words);
            }
            "rawBlock" if node.attr_text("format") == "html" => {
                let source = node.attr_text("source");
                for part in parts(&source) {
                    match part {
                        Part::Heading(words) => self.heading(&words),
                        Part::Text(text) => {
                            let lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
                            self.text(&lines.collect::<Vec<_>>().join("\n"));
                        }
                    }
                }
            }
            "rawBlock" => self.text(&node.attr_text("source")),
            "image" | "diagram" => self.text(&node.attr_text("alt")),
            "embed" => self.text(&node.attr_text("title")),
            "chart" => {
                self.text(&node.attr_text("title"));
                self.text(&node.attr_text("data"));
            }
            "tableRow" => {
                // Each line of a cell is a paragraph of its own.
                let lines = |cell: &Node| {
                    let lines = cell.content.iter().map(|line| self.line(line));
                    lines.collect::<Vec<_>>().join(" ")
                };
                let cells: Vec<String> = node.content.iter().map(lines).collect();
                self.text(&cells.join("\t"));
            }
            "paragraph" | "codeBlock" | "detailsSummary" => {
                let words = self.line(node);
                self.text(&words);
                for image in node.content.iter().filter(|inside| inside.kind == "image") {
                    self.text(&image.attr_text("alt"));
                }
            }
            _ => node.content.iter().for_each(|inside| self.block(inside)),
        }
    }
}

/// The text of a document, a passage for each heading with what is under it. The place of one is the
/// anchor of its heading, as in `plan.md#dates`. What comes before the first heading has no place.
pub(crate) fn passages(doc: &Node) -> Vec<Passage> {
    let mut reading = Reading::default();
    reading.block(doc);
    reading.found
}

/// The anchors of a document's headings, in order. The same as `headingSlugs` in
/// `packages/export/src/walk.ts`, which the page finds a heading with.
#[cfg(test)]
pub(crate) fn heading_slugs(doc: &Node) -> Vec<String> {
    let slugs = passages(doc).into_iter().map(|section| section.place.at);
    slugs.filter(|slug| !slug.is_empty()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Vec<(String, String, String)> {
        let doc = doc_markdown::parse(text).unwrap_or_else(|_| panic!("too deep")).doc;
        let each = passages(&doc).into_iter().map(|p| (p.place.at, p.place.words, p.text));
        each.collect()
    }

    #[test]
    fn a_document_is_read_heading_by_heading() {
        let text = "Before.\n\n# The plan\n\nWe **open** in May.\n\n- One\n- Two\n\n\
            ## Costs & dates\n\n| Item | Cost |\n| --- | --- |\n| Bikes | 40 |\n\n> ### The plan\n>\n> Again\n";
        let part = |at: &str, words: &str, text: &str| (at.into(), words.into(), text.into());
        assert_eq!(
            read(text),
            [
                part("", "", "Before."),
                part("the-plan", "The plan", "The plan\nWe open in May.\nOne\nTwo"),
                part("costs--dates", "Costs & dates", "Costs & dates\nItem\tCost\nBikes\t40"),
                part("the-plan-1", "The plan", "The plan\nAgain"),
            ]
        );
    }

    #[test]
    fn html_and_blocks_that_are_not_text_are_read_as_they_show() {
        let part = |at: &str, words: &str, text: &str| (at.into(), words.into(), text.into());
        let html = "<!-- <h2>Dates</h2> --><p>First</p><h2 title=\"a > b\">Costs</h2>\
            <ul><li>Forty <b>b</b>ikes</li><li>Helmets</li></ul><style>h2 { top: 0 }</style>\
            <h2>Dates &mdash; 1</h2><p>May</p>\n\n## Dates\n";
        assert_eq!(
            read(html),
            [
                part("", "", "First"),
                part("costs", "Costs", "Costs\nForty bikes\nHelmets"),
                part("dates--1", "Dates — 1", "Dates — 1\nMay"),
                part("dates", "Dates", "Dates"),
            ]
        );
        let cell = "| At |\n| --- |\n| Harbour<br>Station |\n";
        assert_eq!(read(cell), [part("", "", "At\nHarbour Station")]);
        let blocks = ":::chart{type=bar title=\"Rides by month\"}\n```csv\nMay,40\n```\n:::\n\n\
            :::embed{title=\"Station map\" src=\"map.html\"}\n:::\n";
        assert_eq!(read(blocks), [part("", "", "Rides by month\nMay,40\nStation map")]);
        // Comments and scripts end as a browser ends them.
        for (html, shown) in [
            ("a<!-->b", "ab"),
            ("a<!--->b", "ab"),
            ("a<!-- x --!>b", "ab"),
            ("a<!-- x --->b", "ab"),
            ("a<!-- x", "a"),
            ("a<script>'<p>'</SCRIPT >b", "ab"),
            ("a<style>b", "a"),
            ("1 < 2 <b", "1 < 2 <b"),
        ] {
            assert_eq!(outside_tags(html), shown, "{html}");
        }
        assert_eq!(unescaped("A &amp;lt; &#x41;&#66; &hearts; & b"), "A &lt; AB &hearts; & b");
    }

    #[test]
    fn anchors_are_those_of_the_git_host() {
        let slugs = |text: &str| {
            heading_slugs(&doc_markdown::parse(text).unwrap_or_else(|_| panic!("too deep")).doc)
        };
        assert_eq!(slugs("# Été, *vite*!\n\n# snake_case 1.2\n"), ["été-vite", "snake_case-12"]);
        assert_eq!(slugs("# A\n\n# A\n\n# A-1\n\n# A\n"), ["a", "a-1", "a-1-1", "a-2"]);
        assert_eq!(
            slugs("# Cost[^b]\n\nText[^a]\n\n# More[^a]\n\n[^a]: One\n[^b]: Two\n"),
            ["cost1", "more2"]
        );
        assert_eq!(slugs("<h2>By <b>hand</b></h2>\n\n# By hand\n"), ["by-hand", "by-hand-1"]);
        assert_eq!(slugs("# With <kbd>Enter</kbd>\n"), ["with-enter"]);
    }
}
