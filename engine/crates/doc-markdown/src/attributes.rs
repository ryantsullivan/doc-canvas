//! The attributes of a directive, from their source: `{key=value title="A title"}`.

use crate::entities::decode_attribute;
use crate::reader::is_space_or_punctuation;

/// Attributes by name, in the order they were first written. A later value replaces an earlier one,
/// and classes add up. The parser has already checked the syntax.
pub fn parse(source: &str) -> Vec<(String, String)> {
    let mut result: Vec<(String, String)> = Vec::new();
    let mut set = |name: &str, value: &str| {
        let value = decode_attribute(value);
        match result.iter_mut().find(|(other, _)| other == name) {
            Some((_, old)) if name == "class" && !old.is_empty() => {
                old.push(' ');
                old.push_str(&value);
            }
            Some((_, old)) => *old = value,
            None => result.push((name.into(), value)),
        }
    };
    let inside = source.strip_prefix('{').unwrap_or(source);
    let mut rest = inside.strip_suffix('}').unwrap_or(inside);

    loop {
        rest = rest.trim_start_matches([' ', '\t', '\n']);
        let Some(first) = rest.chars().next() else { break };
        if first == '#' || first == '.' {
            let end = rest[1..].find(['#', '.', ' ', '\t', '\n']).map_or(rest.len(), |at| at + 1);
            set(if first == '#' { "id" } else { "class" }, &rest[1..end]);
            rest = &rest[end..];
            continue;
        }

        let end = rest
            .char_indices()
            .skip(1)
            .find(|(_, char)| !is_name(*char))
            .map_or(rest.len(), |(at, _)| at);
        let name = &rest[..end];
        let after = rest[end..].trim_start_matches([' ', '\t', '\n']);
        let Some(value) = after.strip_prefix('=') else {
            set(name, "");
            rest = after;
            continue;
        };
        let value = value.trim_start_matches([' ', '\t', '\n']);
        let quote = value.chars().next().filter(|char| matches!(char, '"' | '\''));
        let (value, after) = match quote {
            Some(quote) => value[1..].split_once(quote).unwrap_or((&value[1..], "")),
            None => value.split_at(value.find([' ', '\t', '\n']).unwrap_or(value.len())),
        };
        set(name, value);
        rest = after;
    }

    result
}

/// Whether a character can come after the first one of a name. The parser takes a tab for a part of it.
fn is_name(char: char) -> bool {
    matches!(char, '-' | '.' | ':' | '_' | '\t') || !is_space_or_punctuation(char)
}
