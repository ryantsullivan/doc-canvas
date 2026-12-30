//! `reshape`: a new draft of the whole document, which the person takes whole or section by section.

use super::{Call, Mode, Result, answer, call_error, failed, refuse, suggestion, unknown_block};
use crate::words::count;
use canvas_engine::ToolOutput;
use doc_live::{
    Drafted, Range, Reshaped, blocks_from_markdown, find_block, list_suggestions, plan_draft,
    reject_suggestion, reshape, without_block_ids,
};
use doc_markdown::trim;
use doc_model::{Node, Transform};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct Reshape {
    path: String,
    draft: String,
    reason: String,
    mode: Option<Mode>,
}

/// The ids in a line that keeps blocks: `[b1a2b3c4d]`, or `[b1a2b3c4d..b5e6f7g8h]` for a run.
fn kept(line: &str) -> Option<(&str, &str)> {
    let inside = trim(line).strip_prefix('[')?.strip_suffix(']')?;
    let (first, last) = inside.split_once("..").unwrap_or((inside, inside));
    let is_id = |id: &str| {
        let is_plain = |byte: u8| byte.is_ascii_digit() || byte.is_ascii_lowercase();
        id.len() == 9 && id.starts_with('b') && id.bytes().all(is_plain)
    };
    (is_id(first) && is_id(last)).then_some((first, last))
}

/// The blocks of a draft. Those that it names are the ones of the document.
fn drafted(node: &Node, draft: &str) -> Result<Vec<Drafted>> {
    let place = |id: &str| {
        let at = node.children().iter().position(|block| block.attrs().text("bid") == id);
        at.map_or_else(
            || match find_block(node, id) {
                Some(_) => refuse(format!(
                    "{id} is inside another block. Name the whole block, or write its text."
                )),
                None => refuse(unknown_block(id)),
            },
            Ok,
        )
    };
    let mut blocks: Vec<Drafted> = Vec::new();
    let mut text = String::new();
    let add = |blocks: &mut Vec<Drafted>, text: &mut String| {
        let new = blocks_from_markdown(text, None).map_err(call_error)?;
        blocks.extend(new.nodes().iter().map(|block| Drafted::New(without_block_ids(block))));
        text.clear();
        Ok::<_, canvas_engine::ToolError>(())
    };
    let mut fence: Option<&str> = None;
    for line in draft.lines() {
        let start = line.trim_start();
        let mark = ["```", "~~~"].into_iter().find(|mark| start.starts_with(mark));
        if let Some((first, last)) = kept(line).filter(|_| fence.is_none()) {
            add(&mut blocks, &mut text)?;
            let (first, last) = (place(first)?, place(last)?);
            if first > last {
                return refuse(format!("{} runs backwards.", trim(line)));
            }
            for at in first..=last {
                if blocks.iter().any(|block| matches!(block, Drafted::Kept(known) if *known == at))
                {
                    return refuse(format!("{} keeps a block that is kept already.", trim(line)));
                }
                blocks.push(Drafted::Kept(at));
            }
            continue;
        }
        match (fence, mark) {
            (None, Some(mark)) => fence = Some(mark),
            (Some(open), Some(mark)) if open == mark => fence = None,
            _ => {}
        }
        text.push_str(line);
        text.push('\n');
    }
    add(&mut blocks, &mut text)?;
    Ok(blocks)
}

fn words<'a>(blocks: impl Iterator<Item = &'a Node>) -> usize {
    blocks.map(|block| count(&block.text_between(0, block.content().size(), " ", " "))).sum()
}

/// What one part of the draft does, for the margin.
fn said(part: &Reshaped, old: &[&Node]) -> String {
    let title = |title: &String| match title.is_empty() {
        true => "The start".into(),
        false => format!("“{title}”"),
    };
    let titles: Vec<_> = part.titles.iter().map(title).collect();
    let titles = titles.join(" and ");
    if part.pieces.len() > 1 {
        return format!("{titles}: text moves between them.");
    }
    let piece = &part.pieces[0];
    let before = words(old[piece.old.clone()].iter().copied());
    let after = words(piece.new.iter());
    match (piece.old.is_empty(), piece.new.is_empty()) {
        (true, _) => format!("{titles} is new."),
        (_, true) => format!("{titles} goes."),
        _ if before == after => format!("{titles} changes."),
        _ => format!("{titles}: {before} words become {after}."),
    }
}

impl Call<'_> {
    pub async fn reshape(&self, args: Reshape) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        page.assert_alone()?;
        let mode = page.decide(false, args.mode)?;
        if trim(&args.reason).is_empty() {
            return refuse("Give a reason: one plain line that says what the draft is for.");
        }
        let node = page.node()?;
        let open = list_suggestions(&node);
        if let Some(other) = open.iter().find(|open| open.author != "claude") {
            return refuse(format!(
                "The doc has open suggestions of {}. Ask for them to be settled first, or change single \
                 passages with propose_edit.",
                other.author
            ));
        }
        // A new draft takes the place of what Claude suggested before.
        let own: Vec<_> = open.into_iter().map(|open| open.id).collect();
        let without_own =
            |tr: &mut Transform| own.iter().try_for_each(|id| Ok(reject_suggestion(tr, id)?));
        let mut before = Transform::new(node.clone());
        without_own(&mut before).map_err(call_error)?;
        let before = before.doc;
        let draft = drafted(&before, &args.draft)?;
        if draft.is_empty() {
            return refuse("The draft is empty. Name the blocks to keep, and write the others.");
        }
        let old: Vec<&Node> = before.children().iter().collect();
        let parts = plan_draft(before.children(), &draft, without_block_ids);
        let _working = page.claude().work("Reshaping the document", None);
        if !own.is_empty() {
            page.change(None, |tr| without_own(tr))?;
        }
        // In their order, so that new sections next to each other keep it. Each is a change to take back.
        let (mut made, mut late) = (Vec::new(), Vec::new());
        if mode == Mode::Direct {
            let new = draft.iter().map(|block| match block {
                Drafted::Kept(at) => without_block_ids(old[*at]),
                Drafted::New(node) => node.clone(),
            });
            let new: Vec<Node> = new.collect();
            let changes = page.change(None, |tr| {
                let range = place_of(&tr.doc, &old, &(0..old.len()))?;
                reshape(tr, &[(range, new)], None)
            })?;
            if changes > 0 {
                made.extend(parts.iter().map(|part| (said(part, &old), None)));
            }
        }
        for part in parts.iter().filter(|_| mode == Mode::Suggest) {
            let what = said(part, &old);
            let by = suggestion(&format!("{what} {}", trim(&args.reason)));
            let done = page.change(Some(&by), |tr| {
                let mut pieces = Vec::new();
                for piece in &part.pieces {
                    let range = place_of(&tr.doc, &old, &piece.old)?;
                    pieces.push((range, piece.new.clone()));
                }
                reshape(tr, &pieces, Some(&by))
            });
            match done {
                Ok(0) => {}
                Ok(_) => made.push((what, Some(by.id))),
                Err(_) => late.push(what),
            }
        }
        if made.is_empty() && late.is_empty() {
            let text = match own.is_empty() {
                true => "The doc already reads that way; nothing changed.",
                false => "Took back your open suggestions: without them the doc reads that way.",
            };
            return Ok(answer(json!({ "path": page.path, "changed": !own.is_empty() }), text));
        }
        if made.is_empty() {
            return Err(failed(
                "the page changed at the same moment. Read it again, then try again",
            ));
        }
        let after = page.node()?;
        let blocks = draft.iter().map(|block| match block {
            Drafted::Kept(at) => old[*at],
            Drafted::New(node) => node,
        });
        let summary = json!({
            "path": page.path,
            "mode": mode.name(),
            "wordsBefore": words(old.iter().copied()),
            "wordsAfter": words(blocks),
            "parts": made.len(),
            "blocks": after.children().len(),
        });
        let mut text = match mode {
            Mode::Suggest => {
                "Drafted. The person reads it with and without the changes, and takes it whole or by \
                 part:"
            }
            Mode::Direct => "Changed directly:",
        }
        .to_owned();
        for (what, id) in &made {
            let id = id.as_ref().map(|id| format!(" ({id})")).unwrap_or_default();
            text += &format!("\n- {what}{id}");
        }
        if !late.is_empty() {
            text += &format!(
                "\nThe person changed these at the same moment, so they are as they were: {}",
                late.join(" ")
            );
        }
        Ok(answer(summary, text))
    }
}

/// Where some blocks of the document as it was read are now. It is an error when they are not the same.
fn place_of(doc: &Node, old: &[&Node], blocks: &std::ops::Range<usize>) -> doc_live::Result<Range> {
    let changed = || doc_live::Error::Call("The page changed.".into());
    let find = |block: &Node| {
        let (at, now) = find_block(doc, block.attrs().text("bid")).ok_or_else(changed)?;
        if now == block { Ok((at, at + now.size())) } else { Err(changed()) }
    };
    if blocks.is_empty() {
        // New blocks go right before the next one that was there: after what was suggested for those before.
        let at = match old.get(blocks.start) {
            Some(next) => find_block(doc, next.attrs().text("bid")).ok_or_else(changed)?.0,
            None => doc.content().size(),
        };
        return Ok(Range { from: at, to: at });
    }
    let mut range: Option<Range> = None;
    for block in &old[blocks.clone()] {
        let (from, to) = find(block)?;
        match &mut range {
            Some(range) if range.to == from => range.to = to,
            Some(_) => return Err(changed()),
            None => range = Some(Range { from, to }),
        }
    }
    range.ok_or_else(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_with_ids_keeps_blocks() {
        assert_eq!(kept("[b1a2b3c4d]"), Some(("b1a2b3c4d", "b1a2b3c4d")));
        assert_eq!(kept(" [b1a2b3c4d..b00000000] "), Some(("b1a2b3c4d", "b00000000")));
        assert_eq!(kept("[between a]"), None);
        assert_eq!(kept("[b1a2b3c4d](x)"), None);
    }
}
