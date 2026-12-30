//! Small pieces of JavaScript that the TypeScript version leans on, so that both agree on the odd
//! characters too.

use serde_json::Value;

/// What `\s` matches in a JavaScript regular expression.
pub fn is_space(char: char) -> bool {
    (char.is_whitespace() && char != '\u{85}') || char == '\u{FEFF}'
}

/// `String.prototype.trim`.
pub fn trim(value: &str) -> &str {
    value.trim_matches(is_space)
}

/// What `\w` matches in a JavaScript regular expression.
pub fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// `value` without `prefix`, whatever the case of its ASCII letters.
pub fn strip_prefix_ci<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    let head = value.as_bytes().get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix.as_bytes()).then(|| &value[prefix.len()..])
}

/// `value` without `suffix`, whatever the case of its ASCII letters.
pub fn strip_suffix_ci<'a>(value: &'a str, suffix: &str) -> Option<&'a str> {
    let at = value.len().checked_sub(suffix.len())?;
    let tail = &value.as_bytes()[at..];
    tail.eq_ignore_ascii_case(suffix.as_bytes()).then(|| &value[..at])
}

/// Where `needle` first is in `value`, whatever the case of its ASCII letters.
pub fn find_ci(value: &str, needle: &str) -> Option<usize> {
    value
        .as_bytes()
        .windows(needle.len())
        .position(|window| window.eq_ignore_ascii_case(needle.as_bytes()))
}

/// `Number(value)`.
pub fn to_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(value) => f64::from(u8::from(*value)),
        Value::Number(value) => value.as_f64().unwrap_or(f64::NAN),
        Value::String(value) if trim(value).is_empty() => 0.0,
        Value::String(value) => trim(value).parse().unwrap_or(f64::NAN),
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

/// A number as text.
pub fn number_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e21 {
        format!("{value:.0}")
    } else {
        value.to_string()
    }
}

/// What `^` matches after in a JavaScript regular expression with the `m` flag.
pub fn is_line_end(char: char) -> bool {
    matches!(char, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}
