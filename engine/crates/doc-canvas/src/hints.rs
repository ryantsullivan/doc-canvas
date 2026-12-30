//! What stands in a document before anyone has written in it: a title, or a template with its hints. A
//! person may have put it there, and it is still nothing to protect with suggestions.

use crate::docs::{Docs, words_of};
use crate::words::squeeze;
use doc_live::is_empty;
use doc_markdown::{Node as Block, Suggestions, parse, serialize};
use doc_model::{Fragment, Node};
use serde_json::json;

/// No template is longer than this.
const LONGEST: usize = 20_000;

/// Whether nothing is written yet but a title, or a template is as it was put in.
pub fn is_unwritten(docs: &Docs, path: &str, doc: &Node) -> bool {
    let blocks = doc.content().nodes();
    let is_title =
        |block: &&Node| block.name() == "heading" && block.attrs().get("level") == Some(&json!(1));
    let title = blocks.first().filter(is_title);
    let rest = &blocks[usize::from(title.is_some())..];
    if rest.iter().all(|block| block.name() == "paragraph" && is_empty(block.content())) {
        return true;
    }
    if doc.content().size() > LONGEST {
        return false;
    }
    let all = doc.to_json().content;
    let below = text_of(&all[usize::from(title.is_some())..]);
    let typed = title.map(Node::all_text);
    templates(docs, path, typed.as_deref()).any(|template| {
        // A title can have words of the template before it, such as "ADR:".
        let has_title = template.first().is_some_and(is_heading);
        text_of(&template[usize::from(has_title)..]) == below
    })
}

/// Whether the text of a section is still the hint that a template has under that heading.
pub fn is_hint(docs: &Docs, path: &str, heading: &str, body: &Fragment) -> bool {
    let blocks: Vec<_> = body.nodes().iter().map(Node::to_json).collect();
    let body = text_of(&blocks);
    templates(docs, path, None).any(|template| {
        let is_it = |block: &Block| {
            is_heading(block) && squeeze(&words_of(block)).eq_ignore_ascii_case(&squeeze(heading))
        };
        let Some(at) = template.iter().position(is_it) else { return false };
        let below = &template[at + 1..];
        let end = below.iter().position(is_heading).unwrap_or(below.len());
        text_of(&below[..end]) == body
    })
}

fn templates(docs: &Docs, path: &str, title: Option<&str>) -> impl Iterator<Item = Vec<Block>> {
    let texts = docs.templates().into_iter();
    let texts =
        texts.filter_map(move |template| docs.template_text(Some(&template.name), path, title));
    texts.filter_map(|text| Some(parse(&text).ok()?.doc.content)).collect::<Vec<_>>().into_iter()
}

fn is_heading(block: &Block) -> bool {
    block.kind == "heading"
}

/// Blocks as Markdown, with what is suggested, since somebody wrote that too. An empty paragraph at the end, where a person can go on, does not count.
fn text_of(blocks: &[Block]) -> String {
    serialize(blocks, None, Suggestions::Accepted).trim().into()
}
