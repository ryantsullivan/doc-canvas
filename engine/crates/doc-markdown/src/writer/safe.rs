//! Escapes characters that would mean something else where they are written. It follows `safe` of
//! `mdast-util-to-markdown`, with the rules of the extensions the editor uses.

use crate::js::{is_space, is_word};
use crate::reader::is_punctuation;
use Construct as C;

/// What is being written, from the outside in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Construct {
    Autolink,
    Blockquote,
    CodeLang,
    CodeMeta,
    DestinationLiteral,
    DestinationRaw,
    Emphasis,
    HeadingAtx,
    Image,
    Label,
    Link,
    List,
    ListItem,
    Phrasing,
    Reference,
    Strikethrough,
    Strong,
    TableCell,
    TitleQuote,
}

/// A character to escape, when all that the rule says about its place is true.
struct Rule {
    char: char,
    /// First on a line, after `before` if there is that.
    at_break: bool,
    before: Option<Near>,
    after: Option<Near>,
    within: &'static [Construct],
    outside: &'static [Construct],
}

/// What is next to a character.
#[derive(Clone, Copy)]
enum Near {
    Any(&'static str),
    /// One of these, or the end.
    AnyOrEnd(&'static str),
    /// A letter or one of these.
    LetterOr(&'static str),
    /// A word character or one of these.
    WordOr(&'static str),
    /// One or more digits.
    Digits,
    /// One or more colons.
    Colons,
    /// `www`.
    Www,
}

impl Near {
    fn is_after(self, char: Option<char>) -> bool {
        match (self, char) {
            (Near::AnyOrEnd(_), None) => true,
            (_, None) => false,
            (Near::Any(set) | Near::AnyOrEnd(set), Some(char)) => set.contains(char),
            (Near::LetterOr(set), Some(char)) => char.is_ascii_alphabetic() || set.contains(char),
            (Near::WordOr(set), Some(char)) => {
                u8::try_from(char).is_ok_and(is_word) || set.contains(char)
            }
            _ => false,
        }
    }

    /// Whether it is right before `at`.
    fn is_before(self, value: &[char], at: usize) -> bool {
        match self {
            Near::Www => at >= 3 && value[at - 3..at].iter().all(|char| matches!(char, 'w' | 'W')),
            _ => at > 0 && self.is_after(Some(value[at - 1])),
        }
    }
}

const fn rule(
    char: char,
    before: Option<Near>,
    after: Option<Near>,
    within: &'static [Construct],
    outside: &'static [Construct],
) -> Rule {
    Rule { char, at_break: false, before, after, within, outside }
}

const fn at_break(char: char, before: Option<Near>, after: Option<Near>) -> Rule {
    Rule { char, at_break: true, before, after, within: &[], outside: &[] }
}

const LINE_ENDS: Option<Near> = Some(Near::Any("\r\n"));
const ONE_LINE: &[Construct] =
    &[C::CodeLang, C::CodeMeta, C::DestinationLiteral, C::HeadingAtx, C::TableCell];
const PHRASING: &[Construct] = &[C::Phrasing];
const SPANS: &[Construct] =
    &[C::Autolink, C::DestinationLiteral, C::DestinationRaw, C::Reference, C::TitleQuote];
const NO_ADDRESS: &[Construct] = &[C::Autolink, C::Link, C::Image, C::Label];

/// In the order of the JavaScript version, which counts for the rules about the start of a line.
const RULES: &[Rule] = &[
    rule('\t', None, LINE_ENDS, PHRASING, &[]),
    rule('\t', LINE_ENDS, None, PHRASING, &[]),
    rule('\t', None, None, &[C::CodeLang], &[]),
    rule('\r', None, None, ONE_LINE, &[]),
    rule('\n', None, None, ONE_LINE, &[]),
    rule('\r', LINE_ENDS, None, PHRASING, &[]),
    rule('\r', None, Some(Near::Any("\r")), PHRASING, &[]),
    rule('\n', Some(Near::Any("\n")), None, PHRASING, &[]),
    rule('\n', None, LINE_ENDS, PHRASING, &[]),
    rule(' ', None, LINE_ENDS, PHRASING, &[]),
    rule(' ', LINE_ENDS, None, PHRASING, &[]),
    rule(' ', None, None, &[C::CodeLang], &[]),
    rule('!', None, Some(Near::Any("[")), PHRASING, SPANS),
    rule('"', None, None, &[C::TitleQuote], &[]),
    at_break('#', None, None),
    rule('#', None, Some(Near::AnyOrEnd("\r\n")), &[C::HeadingAtx], &[]),
    rule(
        '&',
        None,
        Some(Near::LetterOr("#")),
        &[
            C::CodeLang,
            C::CodeMeta,
            C::DestinationLiteral,
            C::DestinationRaw,
            C::Phrasing,
            C::TitleQuote,
        ],
        &[],
    ),
    rule('(', None, None, &[C::DestinationRaw], &[]),
    rule('(', Some(Near::Any("]")), None, PHRASING, SPANS),
    at_break(')', Some(Near::Digits), None),
    rule(')', None, None, &[C::DestinationRaw], &[]),
    at_break('*', None, Some(Near::Any(" \t\r\n*"))),
    rule('*', None, None, PHRASING, SPANS),
    at_break('+', None, Some(Near::Any(" \t\r\n"))),
    at_break('-', None, Some(Near::Any(" \t\r\n-"))),
    at_break('.', Some(Near::Digits), Some(Near::AnyOrEnd(" \t\r\n"))),
    at_break('<', None, Some(Near::LetterOr("!/?"))),
    rule('<', None, Some(Near::LetterOr("!/?")), PHRASING, SPANS),
    rule('<', None, None, &[C::DestinationLiteral, C::Autolink], &[]),
    rule('<', Some(Near::Any("( ")), None, &[C::DestinationRaw], &[]),
    at_break('=', None, None),
    at_break('>', None, None),
    rule('>', None, None, &[C::DestinationLiteral, C::Autolink], &[]),
    at_break('[', None, None),
    rule('[', None, None, PHRASING, SPANS),
    rule('[', None, None, &[C::Label, C::Reference], &[]),
    rule('\\', None, LINE_ENDS, PHRASING, &[]),
    rule(']', None, None, &[C::Label, C::Reference], &[]),
    at_break('_', None, None),
    rule('_', None, None, PHRASING, SPANS),
    at_break('`', None, None),
    rule('`', None, None, &[C::CodeLang, C::CodeMeta], &[]),
    rule('`', None, None, PHRASING, SPANS),
    at_break('~', None, None),
    // Addresses written as they are.
    rule('@', Some(Near::WordOr("+-.")), Some(Near::WordOr("-.")), PHRASING, NO_ADDRESS),
    rule('.', Some(Near::Www), None, PHRASING, NO_ADDRESS),
    rule(':', Some(Near::Any("PSps")), Some(Near::Any("/")), PHRASING, NO_ADDRESS),
    // Footnotes.
    rule('[', None, None, &[C::Label, C::Phrasing, C::Reference], &[]),
    // Strikethrough.
    rule('~', None, None, PHRASING, SPANS),
    // Tables.
    at_break('|', None, Some(Near::Any("\t :-"))),
    rule('|', None, None, &[C::TableCell], &[]),
    at_break(':', None, Some(Near::Any("-"))),
    at_break('-', None, Some(Near::Any(":|-"))),
    // Math.
    rule('$', None, None, PHRASING, &[]),
    at_break('$', None, Some(Near::Any("$"))),
    // Directives. A `:` in text is left alone: the editor reads `:name` there as text.
    at_break(':', Some(Near::Colons), None),
    // Frontmatter.
    at_break('-', None, Some(Near::Any("-"))),
];

fn is_line_end(char: char) -> bool {
    matches!(char, '\r' | '\n')
}

fn is_blank(char: char) -> bool {
    matches!(char, '\t' | ' ')
}

impl Rule {
    fn applies(&self, stack: &[Construct]) -> bool {
        let is_in = |list: &[Construct]| list.iter().any(|construct| stack.contains(construct));
        (self.within.is_empty() || is_in(self.within)) && !is_in(self.outside)
    }

    fn matches(&self, value: &[char], at: usize) -> bool {
        if self.after.is_some_and(|after| !after.is_after(value.get(at + 1).copied())) {
            return false;
        }
        if !self.at_break {
            return self.before.is_none_or(|before| before.is_before(value, at));
        }
        let mut start = at;
        if let Some(before) = self.before {
            let is_part = |char: char| match before {
                Near::Colons => char == ':',
                _ => char.is_ascii_digit(),
            };
            while start > 0 && is_part(value[start - 1]) {
                start -= 1;
            }
            // Of a run of colons, only the last one is meant.
            let more = matches!(before, Near::Colons) && value.get(at + 1) == Some(&':');
            if start == at || more {
                return false;
            }
        }
        while start > 0 && is_blank(value[start - 1]) {
            start -= 1;
        }
        start > 0 && is_line_end(value[start - 1])
    }
}

/// Whether a line break has to be written as a space.
pub fn needs_one_line(stack: &[Construct]) -> bool {
    ONE_LINE.iter().any(|construct| stack.contains(construct))
}

/// Code and math cannot have escapes: join a line that would start a block to the one before it.
pub fn join_unsafe_lines(value: &str) -> String {
    if !value.contains(is_line_end) {
        return value.into();
    }
    let mut value: Vec<char> = value.chars().collect();
    for rule in RULES.iter().filter(|rule| rule.at_break) {
        let mut at = 0;
        while at < value.len() {
            if value[at] == rule.char && rule.matches(&value, at) {
                let line = value[..at].iter().rposition(|char| is_line_end(*char)).unwrap_or(0);
                if value[line] == '\n' && line > 0 && value[line - 1] == '\r' {
                    value.remove(line);
                    value[line - 1] = ' ';
                    at -= 1;
                } else {
                    value[line] = ' ';
                }
            }
            at += 1;
        }
    }
    value.into_iter().collect()
}

/// A character as a letter, a space or punctuation decides what `*` and `_` next to it do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    Letter,
    Space,
    Punctuation,
}

/// No character counts as a letter.
pub fn classify(char: Option<char>) -> Class {
    match char {
        Some(char) if is_space(char) => Class::Space,
        Some(char) if is_punctuation(char) => Class::Punctuation,
        _ => Class::Letter,
    }
}

pub fn encode_reference(char: char) -> String {
    format!("&#x{:X};", u32::from(char))
}

/// Write `input` so that it reads back as text between `before` and `after`. With `references`, a
/// backtick is written as a character reference.
pub fn safe(
    stack: &[Construct],
    input: &str,
    before: &str,
    after: &str,
    references: bool,
) -> String {
    let mut value: Vec<char> = before.chars().collect();
    let offset = value.len();
    value.extend(input.chars());
    let end = value.len();
    value.extend(after.chars());

    let rules: Vec<_> = RULES.iter().filter(|rule| rule.applies(stack)).collect();
    let percent = stack.contains(&C::Autolink);
    // Which characters to escape, and whether that depends on what is before and after them.
    let unsafe_at: Vec<Option<(bool, bool)>> = (0..value.len())
        .map(|at| {
            let mut found = None;
            if percent && (value[at] <= ' ' || value[at] == '\u{7F}') {
                found = Some((false, false));
            }
            for rule in rules.iter().filter(|rule| rule.char == value[at]) {
                if rule.matches(&value, at) {
                    let (before, after) = found.unwrap_or((true, true));
                    found = Some((
                        before && (rule.before.is_some() || rule.at_break),
                        after && rule.after.is_some(),
                    ));
                }
            }
            found
        })
        .collect();
    let is_unsafe = |at: usize| unsafe_at.get(at).copied().flatten();
    let is_letter = |at: usize| classify(value.get(at).copied()) == Class::Letter;
    // JavaScript compares places in UTF-16, where only such a letter is both the first and the last.
    let is_one_unit = |at: usize| value[at].len_utf16() == 1;
    let is_attention = |at: usize| matches!(value.get(at), Some('*' | '_'));

    let mut out = String::with_capacity(input.len());
    let mut start = offset;
    let mut at = offset;
    while at < end {
        let position = at;
        at += 1;
        let Some((needs_before, needs_after)) = unsafe_at[position] else { continue };
        // A `_` inside a word.
        if value[position] == '_'
            && position > 0
            && is_letter(position - 1)
            && is_unsafe(position - 1).is_none()
            && !(position - 1 == offset
                && is_one_unit(offset)
                && offset > 0
                && is_attention(offset - 1))
        {
            let size = value[position..end].iter().take_while(|char| **char == '_').count();
            let last = position + size;
            if (position..last).all(|at| unsafe_at[at].is_some())
                && last < value.len()
                && is_letter(last)
                && is_unsafe(last).is_none()
                && !(last == end - 1 && is_one_unit(last) && is_attention(end))
            {
                at = last;
                continue;
            }
        }
        // One escape is enough when one unsafe character depends on the other.
        if (needs_after && position + 1 < end && is_unsafe(position + 1) == Some((false, false)))
            || (needs_before
                && position > offset
                && is_unsafe(position - 1) == Some((false, false)))
        {
            continue;
        }
        let char = value[position];
        if start < position {
            push_text(&mut out, &value[start..position], (!percent).then_some("\\"));
        }
        start = position + 1;
        if percent {
            out.push_str(&format!("%{:02X}", u32::from(char)));
        } else if char.is_ascii_punctuation() && !(references && char == '`') {
            out.push('\\');
            out.push(char);
        } else {
            out.push_str(&encode_reference(char));
        }
    }
    push_text(&mut out, &value[start.min(end)..end], (!percent).then_some(after));
    out
}

/// Add text; with what comes after it, a backslash that would escape something is escaped.
fn push_text(out: &mut String, text: &[char], after: Option<&str>) {
    let after = after.map(|after| after.chars().next());
    for (index, char) in text.iter().enumerate() {
        out.push(*char);
        if let Some(after) = after
            && *char == '\\'
            && text
                .get(index + 1)
                .copied()
                .or(after)
                .is_some_and(|char| char.is_ascii_punctuation())
        {
            out.push('\\');
        }
    }
}
