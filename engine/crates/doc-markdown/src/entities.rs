//! Character references in the values of directive attributes, read like `parse-entities` does.

use crate::reader::decode_named;

/// Names that count without a semicolon.
const LEGACY: [&str; 106] = [
    "AElig", "AMP", "Aacute", "Acirc", "Agrave", "Aring", "Atilde", "Auml", "COPY", "Ccedil",
    "ETH", "Eacute", "Ecirc", "Egrave", "Euml", "GT", "Iacute", "Icirc", "Igrave", "Iuml", "LT",
    "Ntilde", "Oacute", "Ocirc", "Ograve", "Oslash", "Otilde", "Ouml", "QUOT", "REG", "THORN",
    "Uacute", "Ucirc", "Ugrave", "Uuml", "Yacute", "aacute", "acirc", "acute", "aelig", "agrave",
    "amp", "aring", "atilde", "auml", "brvbar", "ccedil", "cedil", "cent", "copy", "curren", "deg",
    "divide", "eacute", "ecirc", "egrave", "eth", "euml", "frac12", "frac14", "frac34", "gt",
    "iacute", "icirc", "iexcl", "igrave", "iquest", "iuml", "laquo", "lt", "macr", "micro",
    "middot", "nbsp", "not", "ntilde", "oacute", "ocirc", "ograve", "ordf", "ordm", "oslash",
    "otilde", "ouml", "para", "plusmn", "pound", "quot", "raquo", "reg", "sect", "shy", "sup1",
    "sup2", "sup3", "szlig", "thorn", "times", "uacute", "ucirc", "ugrave", "uml", "uuml",
    "yacute", "yen", "yuml",
];

/// What browsers make of numbers between 128 and 159.
const REPLACED: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";

fn numeric(digits: &str, radix: u32) -> char {
    match u32::from_str_radix(digits, radix) {
        Ok(0) => char::REPLACEMENT_CHARACTER,
        Ok(code @ 128..=159) => REPLACED.chars().nth(code as usize - 128).unwrap_or('\u{FFFD}'),
        Ok(code) => char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER),
        Err(_) => char::REPLACEMENT_CHARACTER,
    }
}

/// Decode the references in an attribute value.
pub fn decode_attribute(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut result = String::with_capacity(value.len());
    let mut done = 0;

    while let Some(found) = value[done..].find('&') {
        let start = done + found;
        result.push_str(&value[done..start]);
        let (digits_at, test): (usize, fn(&u8) -> bool) = match &bytes[start + 1..] {
            [b'#', b'x' | b'X', ..] => (start + 3, u8::is_ascii_hexdigit),
            [b'#', ..] => (start + 2, u8::is_ascii_digit),
            _ => (start + 1, u8::is_ascii_alphanumeric),
        };
        let len = bytes[digits_at..].iter().take_while(|byte| test(byte)).count();
        let body = &value[digits_at..digits_at + len];
        let mut end = digits_at + len;
        let terminated = bytes.get(end) == Some(&b';');
        if terminated {
            end += 1;
        }

        let decoded = if body.is_empty() {
            None
        } else if digits_at > start + 1 {
            let radix = if digits_at == start + 3 { 16 } else { 10 };
            Some(numeric(body, radix).to_string())
        } else if let Some(name) =
            terminated.then(|| decode_named(body).map(str::to_owned)).flatten()
        {
            Some(name)
        } else if terminated && !(1..=len).any(|to| LEGACY.contains(&&body[..to])) {
            None
        } else {
            // The longest name that counts without a semicolon, unless more of a word or `=` follows.
            let name = (1..=len).rev().map(|to| &body[..to]).find(|name| LEGACY.contains(name));
            end = digits_at + name.map_or(0, str::len);
            let next = bytes.get(end);
            name.filter(|_| !next.is_some_and(|byte| *byte == b'=' || byte.is_ascii_alphanumeric()))
                .and_then(|name| decode_named(name).map(str::to_owned))
        };

        match decoded {
            Some(decoded) => result.push_str(&decoded),
            None => result.push_str(&value[start..end]),
        }
        done = end;
    }

    result.push_str(&value[done..]);
    result
}
