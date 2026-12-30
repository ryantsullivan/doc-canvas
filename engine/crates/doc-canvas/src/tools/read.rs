//! The tools that find and read documents.

use super::{Call, Page, Result, answer, refuse, unknown_block};
use crate::facts::State;
use crate::words::{clip, count, cut, plural, spaced};
use canvas_engine::{ToolError, ToolOutput};
use doc_live::{
    Anchor, CommentStatus, TextIndex, atom_preview, find_anchor, find_block, is_empty,
    list_suggestions, needs_claude, to_original,
};
use doc_markdown::{Suggestions, serialize, trim};
use doc_model::{Node, Visit};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};

/// A longer outline has a line for many blocks.
const OUTLINE_LINES: usize = 300;
const OUTLINE_RUN: usize = 25;
/// The most blocks that a run such as `b1..b2` reads.
const RUN_BLOCKS: usize = 200;

#[derive(Deserialize)]
pub struct OpenDoc {
    path: String,
    template: Option<String>,
}

#[derive(Deserialize)]
pub struct SearchDocs {
    query: String,
    limit: Option<usize>,
}

#[derive(Deserialize)]
pub struct ReadDoc {
    path: String,
    #[serde(default)]
    range: Range,
}

#[derive(Default, Deserialize)]
#[serde(untagged)]
enum Range {
    #[default]
    Outline,
    Named(String),
    Blocks(Vec<String>),
}

#[derive(Deserialize)]
pub struct GetSelection {
    path: Option<String>,
}

impl Call<'_> {
    pub async fn open_doc(&self, args: OpenDoc) -> Result<ToolOutput> {
        let has_ending = args.path.rsplit_once('.').is_some_and(|(_, ending)| {
            !ending.is_empty() && ending.bytes().all(|byte| byte.is_ascii_alphanumeric())
        });
        let path = if has_ending { args.path } else { format!("{}.md", args.path) };
        let path = self.path(&path)?;
        let docs = &self.canvas.docs;
        let file = docs.workspace.root().join(&path);
        let is_new = !file.exists() && docs.get(&path).is_none();
        let template = args.template.filter(|_| is_new);
        if is_new {
            let Some(text) = docs.template_text(template.as_deref(), &path, None) else {
                let names: Vec<_> = docs.templates().into_iter().map(|t| t.name).collect();
                let names = if names.is_empty() { "none".into() } else { names.join(", ") };
                return refuse(format!(
                    "No template named {}. Templates: {names}.",
                    template.unwrap_or_default()
                ));
            };
            docs.create(&path, &text).map_err(super::failed)?;
        }
        let page = self.open(path).await?;
        let url = self.url(&page.path);
        let summary = json!({
            "path": page.path,
            "url": url,
            "created": is_new,
            "template": template,
            "title": docs.summary(&page.path).title,
            "reviewState": page.live.review_state().name(),
            "claudeMode": page.live.meta("claudeMode"),
        });
        let verb = if is_new { "Created" } else { "Opened" };
        let style = self.canvas.style.news(true).map_err(super::failed)?;
        let text = format!("{verb} {}.\n{style}", page.path);
        Ok(answer(summary, text.trim_end()))
    }

    pub async fn list_docs(&self) -> Result<ToolOutput> {
        let docs = self.canvas.docs.list();
        let open = self.canvas.docs.open_paths();
        let lines: Vec<_> = docs
            .iter()
            .map(|doc| {
                let mut line = format!("- {} · \"{}\" · {}", doc.path, doc.title, doc.review_state);
                for (count, noun) in
                    [(doc.open_threads, "open comment"), (doc.open_suggestions, "open suggestion")]
                {
                    if count > 0 {
                        line += &format!(" · {}", plural(count, noun));
                    }
                }
                if open.contains(&doc.path) {
                    line += " · open";
                }
                line
            })
            .collect();
        let text = if lines.is_empty() {
            "No Markdown docs in this repo yet.".into()
        } else {
            lines.join("\n")
        };
        Ok(answer(json!({ "count": docs.len(), "open": open }), text))
    }

    pub async fn search_docs(&self, args: SearchDocs) -> Result<ToolOutput> {
        let hits =
            self.canvas.docs.search(&args.query, args.limit.unwrap_or(30).min(200), usize::MAX);
        let lines = hits
            .iter()
            .map(|hit| format!("- {}:{} ({}): {}", hit.path, hit.line, hit.title, hit.text));
        let text = if hits.is_empty() {
            format!("Nothing matches \"{}\".", args.query)
        } else {
            lines.collect::<Vec<_>>().join("\n")
        };
        Ok(answer(json!({ "count": hits.len() }), text))
    }

    pub async fn read_doc(&self, args: ReadDoc) -> Result<ToolOutput> {
        let page = self.page(&args.path).await?;
        let node = page.node()?;
        let original = to_original(&node).map_err(super::call_error)?.doc;
        let words = count(&original.text_between(0, original.content().size(), " ", " "));
        let state = page.live.review_state().name();
        let mode = page.live.meta("claudeMode");
        let mode = mode.as_str().unwrap_or("auto");
        let mut text = Vec::new();
        if page.live.has_conflict() {
            let line =
                "The file has git conflict markers; the canvas is showing them to the person.";
            text.push(line.into());
        }
        if page.live.is_not_utf8() {
            let line = "The file was changed on disk and is not UTF-8 text any more. This is the text \
                        from before that. Convert the file to UTF-8 without changing its words to \
                        bring the change in.";
            text.push(line.into());
        }
        if !text.is_empty() {
            text.push(String::new());
        }
        let range = match &args.range {
            Range::Outline => "outline",
            Range::Named(name) if name == "outline" || name == "all" => name,
            Range::Named(name) => {
                return refuse(format!(
                    "range is \"outline\", \"all\", or a list of block ids; it was \"{name}\"."
                ));
            }
            Range::Blocks(_) => "blocks",
        };
        text.push(match &args.range {
            Range::Blocks(ids) => {
                let blocks = chosen_blocks(&node, ids)?;
                markdown(&blocks) + &self.modules(&page.path, &blocks)?
            }
            _ if range == "outline" => outline(&node),
            _ => {
                let body = markdown(&node.children().iter().collect::<Vec<_>>());
                match page.live.frontmatter().filter(|frontmatter| !frontmatter.is_empty()) {
                    Some(frontmatter) => format!("---\n{frontmatter}\n---\n\n{body}"),
                    None => body,
                }
            }
        });

        let facts = self.canvas.facts.all(&page.path, &page.live).map_err(super::failed)?;
        let suggestions = open_suggestions(&page, &node);
        let threads = self.canvas.docs.threads(&page.path);
        let threads: Vec<_> =
            threads.into_iter().filter(|thread| thread.status == CommentStatus::Open).collect();
        if !suggestions.is_empty() || !threads.is_empty() {
            text.push(String::new());
        }
        if !suggestions.is_empty() {
            text.push("Open suggestions (the text above is the file without them):".into());
            text.extend(suggestions.iter().cloned());
        }
        if !threads.is_empty() {
            text.push("Open comments:".into());
        }
        let marked = commented(&node);
        // Anchors are about the original text, but a comment can also be on a proposed block.
        let texts = [&original, &node].map(|doc| TextIndex::new(doc).text);
        for thread in &threads {
            // Code and pictures have no marks: look for the text. One that changed in its place reads
            // the same as one that is gone.
            let is_gone = !thread.anchor.quote.is_empty()
                && thread.anchor.part.is_none()
                && !marked.contains(&thread.id)
                && texts.iter().all(|text| find_anchor(text, &thread.anchor).is_none());
            text.push(format!(
                "- {}{}{}{}",
                thread.id,
                spaced(&describe(&thread.anchor)),
                if is_gone { " (that text has changed or is gone)" } else { "" },
                if needs_claude(thread) { " [waiting on you]" } else { "" },
            ));
            let comments = thread.comments.iter();
            text.extend(comments.map(|comment| {
                format!("  - {}: {}", comment.author.told(), clip(&comment.body, 200))
            }));
        }
        let changed: Vec<_> = facts
            .iter()
            .filter(|(_, state)| *state == State::Changed)
            .filter_map(|(fact, _)| Some((&fact.anchor.quote, &fact.source.as_ref()?.at)))
            .map(|(quote, at)| format!("- \"{}\" ({at})", clip(quote, 80)))
            .collect();
        if !changed.is_empty() {
            text.push(
                "\nFacts whose source changed since. Look there, and correct or cite them:".into(),
            );
            text.extend(changed);
        }
        let style = self.canvas.style.news(false).map_err(super::failed)?;
        if !style.is_empty() {
            text.push(format!("\n{style}"));
        }
        let summary = json!({
            "path": page.path,
            "range": range,
            "words": words,
            "reviewState": state,
            "claudeMode": mode,
            "openSuggestions": suggestions.len(),
            "openThreads": threads.len(),
            "waitingOnClaude": threads.iter().filter(|thread| needs_claude(thread)).count(),
        });
        Ok(answer(summary, text.join("\n")))
    }

    /// The modules of the diagrams in some blocks, so that `edit_drawing` can quote them.
    fn modules(&self, path: &str, blocks: &[&Node]) -> Result<String> {
        let mut shown = Vec::new();
        for block in blocks {
            shown.extend(Some(*block).filter(|block| block.name() == "diagram"));
            block.visit(|Visit { node, .. }| {
                shown.extend(Some(node).filter(|node| node.name() == "diagram"));
                true
            });
        }
        let mut text = String::new();
        for diagram in shown {
            let id = diagram.attrs().text("id");
            let workspace = &self.canvas.docs.workspace;
            let file = crate::diagrams::file_of(workspace, path, diagram.attrs().text("src"));
            let module = file.map(|file| crate::diagrams::module(workspace, path, file));
            text += &match module.transpose().map_err(super::failed)?.flatten() {
                Some(module) => format!(
                    "\n\nModule of diagram {id}:\n```jsx\n{}\n```",
                    module.trim_end_matches(doc_markdown::is_space)
                ),
                None => format!("\n\n(Diagram {id} has no module beside the doc.)"),
            };
        }
        Ok(text)
    }

    pub async fn get_selection(&self, args: GetSelection) -> Result<ToolOutput> {
        let paths = match &args.path {
            Some(path) => vec![self.page(path).await?.path],
            None => self.canvas.docs.open_paths(),
        };
        let mut pages = Vec::new();
        for path in paths {
            pages.push(self.open(path).await?);
        }
        let selections = pages
            .iter()
            .flat_map(|page| page.claude().selections().into_iter().map(move |s| (page, s)));
        let Some((page, selection)) = selections.max_by_key(|(_, selection)| selection.changed)
        else {
            let text = "Nobody has the canvas open with a cursor in a doc right now.";
            return Ok(answer(json!({ "selection": null }), text));
        };
        let node = page.node()?;
        let (from, to) = (selection.from, selection.to);
        let mut blocks = Vec::new();
        for (start, block) in node.content().with_offsets() {
            if start < to.max(from + 1) && start + block.size() > from && block.attrs().has("bid") {
                blocks.push(block.attrs().text("bid"));
            }
        }
        let summary = json!({
            "path": page.path, "person": selection.name, "empty": from == to, "blockIds": blocks,
        });
        let (name, path, ids) = (&selection.name, &page.path, blocks.join(", "));
        let text = if from == to {
            let place = if ids.is_empty() { "the doc" } else { &ids };
            format!("{name}'s cursor is in {place} of {path}, with nothing selected.")
        } else {
            let selected = node.text_between(from, to, "\n", " ");
            format!("{name} selected, in {path} ({ids}):\n\n{selected}")
        };
        Ok(answer(summary, text))
    }
}

/// Where a comment is, in words.
pub fn describe(anchor: &Anchor) -> String {
    if let Some(part) = &anchor.part {
        let label = part.text.as_deref().map(trim).filter(|text| !text.is_empty());
        // A comment on a whole block, such as an image, names no diagram.
        if part.diagram.is_empty() {
            let label = label.map(|text| format!(" \"{}\"", clip(text, 80))).unwrap_or_default();
            return format!("on the {}{label}", part.name);
        }
        let label = label.map(|text| format!(" (\"{}\")", clip(text, 80))).unwrap_or_default();
        return format!("on part \"{}\"{label} of diagram \"{}\"", part.name, part.diagram);
    }
    if anchor.quote.is_empty() {
        String::new()
    } else {
        format!("on \"{}\"", clip(&anchor.quote, 80))
    }
}

/// The ids of the comments that are on some text.
pub fn commented(doc: &Node) -> HashSet<String> {
    let mut ids = HashSet::new();
    doc.visit(|Visit { node, .. }| {
        let marks = node.marks().iter().filter(|mark| mark.name() == "comment");
        ids.extend(marks.map(|mark| mark.attrs().text("id").to_owned()));
        true
    });
    ids
}

/// The id of the block at the top that has a position.
pub fn block_at(doc: &Node, at: usize) -> String {
    let mut blocks = doc.content().with_offsets();
    let block = blocks.find(|(start, block)| at < start + block.size()).map(|(_, block)| block);
    let block = block.or(doc.content().last());
    block.map(|block| block.attrs().text("bid").to_owned()).unwrap_or_default()
}

fn open_suggestions(page: &Page, doc: &Node) -> Vec<String> {
    let suggestions = list_suggestions(doc).into_iter().map(|open| {
        let known = page.live.suggestion(&open.id).map(|known| known.author.told().to_owned());
        let who = known.unwrap_or_else(|| {
            if open.author == "claude" { "Claude".into() } else { open.author.clone() }
        });
        let changes = [("delete", &open.deleted), ("insert", &open.inserted)];
        let changes = changes.into_iter().filter(|(_, text)| !text.is_empty());
        let changes: Vec<_> =
            changes.map(|(verb, text)| format!("{verb} \"{}\"", clip(text, 80))).collect();
        let reason =
            if open.reason.is_empty() { String::new() } else { format!(" ({})", open.reason) };
        let block = block_at(doc, open.from);
        format!("- {} by {who} in {block}: {}{reason}", open.id, changes.join(", "))
    });
    suggestions.collect()
}

/// The blocks at the top that these ids are of or in. `b1..b2` is every one from the first to the
/// second.
fn chosen_blocks<'a>(doc: &'a Node, ids: &[String]) -> Result<Vec<&'a Node>> {
    let index = |id: &str| -> Result<usize> {
        let (at, _) = find_block(doc, id).ok_or_else(|| ToolError::new(unknown_block(id)))?;
        let mut blocks = doc.content().with_offsets();
        Ok(blocks.position(|(start, block)| at < start + block.size()).unwrap_or_default())
    };
    let mut chosen = BTreeSet::new();
    for id in ids {
        let (first, last) = match id.split_once("..") {
            Some((first, last)) => (index(first)?, index(last)?),
            None => (index(id)?, index(id)?),
        };
        let (first, last) = (first.min(last), first.max(last));
        if last - first >= RUN_BLOCKS {
            return refuse(format!(
                "That span is {} blocks; read at most {RUN_BLOCKS} at a time.",
                last - first + 1
            ));
        }
        chosen.extend(first..=last);
    }
    Ok(chosen.into_iter().filter_map(|index| doc.content().get(index)).collect())
}

fn markdown(blocks: &[&Node]) -> String {
    let blocks = blocks.iter().map(|block| {
        let text = serialize(&[block.to_json()], None, Suggestions::Original);
        let id = block.attrs().text("bid");
        format!("<!-- bid:{id} -->\n{}", text.trim_end_matches(doc_markdown::is_space))
    });
    blocks.collect::<Vec<_>>().join("\n\n")
}

fn is_inserted(node: &Node) -> bool {
    let suggestion = node.attrs().get("suggestion").and_then(|suggestion| suggestion.get("kind"));
    suggestion.and_then(Value::as_str) == Some("insert")
}

fn has_insert_mark(node: &Node) -> bool {
    node.marks().iter().any(|mark| mark.name() == "suggestionInsert")
}

/// Whether all of a block is only suggested.
fn is_proposal(block: &Node) -> bool {
    if is_inserted(block) {
        return true;
    }
    let (mut has_any, mut is_all) = (false, true);
    block.visit(|Visit { node, .. }| {
        if is_inserted(node) {
            has_any = true;
            return false;
        }
        if node.is_inline() {
            has_any = true;
            is_all &= has_insert_mark(node);
        } else if node.is_leaf() {
            is_all = false;
        }
        is_all
    });
    has_any && is_all
}

/// The text of a block as it is in the file, on one line.
fn original_text(block: &Node) -> String {
    let mut text = String::new();
    block.visit(|Visit { node, .. }| {
        if is_inserted(node) {
            return false;
        }
        if node.is_text() {
            if !has_insert_mark(node) {
                text += node.text();
            }
        } else if node.is_leaf() && !node.is_inline() {
            text += &format!(" [{}] ", node.name());
        } else if !node.is_inline() {
            text.push(' ');
        }
        true
    });
    crate::words::squeeze(&text)
}

fn outline(doc: &Node) -> String {
    if is_empty(doc.content()) {
        return "(The doc is empty.)".into();
    }
    let blocks = doc.children();
    if blocks.len() <= OUTLINE_LINES {
        let lines: Vec<_> = blocks.iter().map(outline_line).collect();
        return format!(
            "{}\n\nRead blocks with range: [ids], or range: \"all\".",
            lines.join("\n")
        );
    }
    let mut lines = Vec::new();
    for part in blocks.split_inclusive(|block| block.name() == "heading") {
        let (heading, run) = match part.split_last() {
            Some((last, run)) if last.name() == "heading" => (Some(last), run),
            _ => (None, part),
        };
        lines.extend(run.chunks(OUTLINE_RUN).map(run_line));
        lines.extend(heading.map(outline_line));
    }
    format!(
        "{}\n\nThis doc has {}, so blocks are listed in runs. Read a run with range: \
         [\"first..last\"], or single blocks by id.",
        lines.join("\n"),
        plural(blocks.len(), "block")
    )
}

fn preview(block: &Node, text: &str, max: usize) -> String {
    let texts = [cut(&atom_preview(block), max), cut(text, max)];
    let some = texts.into_iter().find(|text| !text.is_empty());
    some.unwrap_or_else(|| format!("[{}]", block.name()))
}

fn outline_line(block: &Node) -> String {
    let id = block.attrs().text("bid");
    let is_proposal = is_proposal(block);
    let tag = if is_proposal { "proposed " } else { "" };
    let text = if is_proposal { block.all_text() } else { original_text(block) };
    if block.name() == "heading" {
        return format!("{} {tag}{text} [{id}]", "#".repeat(level(block)));
    }
    let words = match count(&text) {
        0 => String::new(),
        words => format!(", {}", plural(words, "word")),
    };
    format!("  [{id}] {tag}{}{words}: {}", block.name(), preview(block, &text, 70))
}

fn run_line(run: &[Node]) -> String {
    let (Some(first), Some(last)) = (run.first(), run.last()) else { return String::new() };
    if run.len() == 1 {
        return outline_line(first);
    }
    let texts = run.iter().filter(|block| !is_proposal(block)).map(original_text);
    let words = texts.map(|text| count(&text)).sum();
    format!(
        "  [{}..{}] {}, {}: {}",
        first.attrs().text("bid"),
        last.attrs().text("bid"),
        plural(run.len(), "block"),
        plural(words, "word"),
        preview(first, &original_text(first), 50),
    )
}

/// The level of a heading.
pub fn level(heading: &Node) -> usize {
    heading.attrs().get("level").and_then(Value::as_u64).unwrap_or(1) as usize
}
