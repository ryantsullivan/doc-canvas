//! An image with a width. Markdown's own syntax has no place for one, so it is written as the HTML
//! that git hosts and other editors read too: `<img src="flow.png" alt="The flow" width="320">`.
//!
//! `packages/core/src/markdown/sized-image.ts` is the same in TypeScript.

use crate::js::trim;
use crate::node::{Node, to_text};
use serde_json::json;

const NAMES: [&str; 4] = ["src", "alt", "title", "width"];
const SIGNS: [(char, &str); 5] =
    [('&', "&amp;"), ('"', "&quot;"), ('<', "&lt;"), ('>', "&gt;"), ('\n', "&#10;")];

/// The image that a block of HTML is, or `None` for HTML that has anything more to say.
pub fn parse(html: &str) -> Option<Node> {
    let mut rest = trim(html).strip_prefix("<img")?;
    let mut found: [Option<String>; 4] = [const { None }; 4];
    let is_end = |rest: &str| matches!(rest.trim_start_matches(' '), ">" | "/>");
    while !is_end(rest) {
        let (name, after) = rest.strip_prefix(' ')?.trim_start_matches(' ').split_once("=\"")?;
        let index = NAMES.iter().position(|other| *other == name)?;
        let (value, after) = after.split_once('"')?;
        if found[index].is_some() || value.contains(['<', '>', '\r', '\n']) {
            return None;
        }
        found[index] = Some(decode(value)?);
        rest = after;
    }
    let [src, alt, title, width] = found;
    let src = src.filter(|src| !src.is_empty())?;
    let width: u16 = width.filter(|width| is_width(width))?.parse().ok()?;
    Some(Node::new("image").attrs(json!({
        "src": src,
        "alt": alt.unwrap_or_default(),
        "title": title.filter(|title| !title.is_empty()),
        "width": width,
    })))
}

/// The HTML of an image that has a width, or `None` for one that Markdown can write.
pub fn write(node: &Node) -> Option<String> {
    let text = |name| encode(&node.attr_text(name));
    let width = node.attr("width").filter(|width| !width.is_null()).map(to_text)?;
    let src = text("src");
    if src.is_empty() || !is_width(&width) {
        return None;
    }
    let title = match text("title") {
        title if title.is_empty() => title,
        title => format!(" title=\"{title}\""),
    };
    Some(format!("<img src=\"{src}\" alt=\"{}\"{title} width=\"{width}\">", text("alt")))
}

fn is_width(width: &str) -> bool {
    (1..=4).contains(&width.len())
        && width.bytes().all(|byte| byte.is_ascii_digit())
        && !width.starts_with('0')
}

fn encode(value: &str) -> String {
    let value = value.replace("\r\n", "\n").replace('\r', "\n");
    SIGNS.iter().fold(value, |value, (sign, name)| value.replace(*sign, name))
}

/// `None` where there is a name that is not one of ours: then the HTML stays as it is.
fn decode(value: &str) -> Option<String> {
    let mut parts = value.split('&');
    let mut out = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let known = |(sign, name): &(char, &str)| Some((*sign, part.strip_prefix(&name[1..])?));
        let (sign, after) = SIGNS.iter().find_map(known)?;
        out.push(sign);
        out.push_str(after);
    }
    Some(out)
}
