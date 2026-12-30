//! `write_section`: a new section, written in the page block by block, or another text for one that is
//! there.

use super::blocks::{blank_line_at_end, place_after, with_new_ids};
use super::{
    Call, Mode, Page, Result, Rewritten, answer, call_error, failed, refuse, replaced, suggestion,
    unknown_block, with_suggestion,
};
use crate::hints;
use crate::words::{plural, squeeze};
use canvas_engine::{ToolError, ToolOutput};
use doc_live::{Range, blocks_from_markdown, find_block, is_empty, replace_blocks, revisable};
use doc_markdown::trim;
use doc_model::{Fragment, Node, Visit};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

/// A person can follow blocks that come at this pace. A long section comes faster.
const BLOCK_PACE: Duration = Duration::from_millis(160);
const SECTION_TIME: Duration = Duration::from_secs(3);

#[derive(Deserialize)]
pub struct WriteSection {
    path: String,
    heading: String,
    markdown: String,
    after: Option<String>,
    level: Option<usize>,
    reason: Option<String>,
    mode: Option<Mode>,
}

struct Section {
    id: String,
    /// After its heading, up to the next heading of any level: a new text for it leaves the sections
    /// in it alone.
    body: Range,
}

impl Call<'_> {
    pub async fn write_section(&self, args: WriteSection) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        let heading = trim(trim(args.heading.trim_start_matches('#'))).to_owned();
        if heading.is_empty() {
            return refuse("A section needs a heading.");
        }
        let body = blocks_from_markdown(&args.markdown, None).map_err(call_error)?;
        let node = page.node()?;
        let section = find_section(&node, &heading);
        let reason = args.reason.filter(|reason| !reason.is_empty());

        if let Some(section) = section.as_ref().filter(|section| !is_blank(&node, section.body)) {
            // The hint of a template is no text of anyone.
            let text = node.slice(section.body.from, section.body.to).map_err(failed)?;
            let is_hint = hints::is_hint(&self.canvas.docs, &page.path, &heading, &text.content);
            let mode = page.decide(is_hint, args.mode)?;
            let reason = reason.unwrap_or_else(|| format!("Rewrote {heading}"));
            return revise(&page, &node, &heading, section, &body, mode, &reason);
        }

        let mode = page.decide(true, args.mode)?;
        let reason = reason.unwrap_or_else(|| format!("Drafted {heading}"));
        let (anchor, first) = match &section {
            // Only its heading is there, such as in a template.
            Some(section) => (Some(last_block(&node, section)), None),
            None => {
                let after = args.after.as_deref().filter(|id| !id.is_empty() && *id != "end");
                let level = args.level.unwrap_or_else(|| level_after(&node, after));
                let level = json!({ "level": level });
                let text = Node::from_text(&heading, Vec::new());
                let first = Node::new("heading", level.as_object(), text.into(), Vec::new());
                let anchor = after.map(|id| end_of_section(&node, id)).transpose()?;
                (anchor, Some(first.map_err(failed)?))
            }
        };
        let blocks: Vec<_> = first.iter().chain(body.nodes()).map(with_new_ids).collect();
        if blocks.is_empty() {
            let summary = json!({ "path": page.path, "changed": false });
            return Ok(answer(summary, "Nothing to write."));
        }
        let by = (mode == Mode::Suggest).then(|| suggestion(&reason));
        write(&page, &heading, &blocks, anchor.as_deref(), by.as_ref()).await?;

        let ids: Vec<_> = blocks.iter().map(|block| block.attrs().text("bid")).collect();
        let summary = json!({
            "path": page.path, "heading": heading, "mode": mode.name(), "blockIds": ids,
        });
        let text = match &by {
            Some(by) => format!("Suggested a new section \"{heading}\" ({}).", by.id),
            None => format!("Wrote \"{heading}\" ({}).", plural(blocks.len(), "block")),
        };
        Ok(answer(with_suggestion(summary, by.as_ref()), text))
    }
}

/// Give a section that has text another one.
fn revise(
    page: &Page,
    node: &Node,
    heading: &str,
    section: &Section,
    body: &Fragment,
    mode: Mode,
    reason: &str,
) -> Result<ToolOutput> {
    let revised = revisable(node, section.body).map_err(call_error)?;
    let by = (mode == Mode::Suggest).then(|| page.revision_of(revised.as_ref(), reason));
    let range = (section.body.from, section.body.to);
    let _working = page.claude().work(format!("Revising {heading}"), Some(range));
    let written =
        page.rewrite(node, section.body, revised.as_ref(), by.as_ref(), |tr, section| {
            replace_blocks(tr, section, body.nodes(), by.as_ref())
        })?;
    let changes = if let Rewritten::Changed(changes) = written { changes } else { 0 };
    let by = by.filter(|_| changes > 0);
    let summary = json!({
        "path": page.path,
        "heading": heading,
        "blockId": section.id,
        "mode": mode.name(),
        "changes": changes,
    });
    let mut text = match &by {
        _ if let Rewritten::TakenBack(id) = &written => {
            format!("Took back your suggestion {id}: the section stays as it was.")
        }
        _ if changes == 0 => "The section already reads that way; nothing changed.".into(),
        Some(by) => format!("Suggested a revision of \"{heading}\" ({}).", by.id),
        None => format!("Revised \"{heading}\"."),
    };
    if let Some(revised) = revised.filter(|_| changes > 0) {
        text = format!("{text} {}", replaced(node, &revised));
    }
    Ok(answer(with_suggestion(summary, by.as_ref()), text))
}

/// Write blocks one after another, so that the person sees them come. Together they are one change to
/// undo.
async fn write(
    page: &Page,
    heading: &str,
    blocks: &[Node],
    anchor: Option<&str>,
    by: Option<&doc_live::Suggestion>,
) -> Result<()> {
    let working = page.claude().work(format!("Drafting {heading}"), None);
    let run = doc_live::new_id('r');
    let pace = BLOCK_PACE.min(SECTION_TIME / blocks.len() as u32);
    for (index, block) in blocks.iter().enumerate() {
        if index > 0 {
            tokio::time::sleep(pace).await;
        }
        let written = page.write(by, Some(&run), |tr| {
            if index == 0
                && anchor.is_none()
                && by.is_none()
                && is_empty(tr.doc.content())
                && !(page.claude().is_watched() && blank_line_at_end(&tr.doc).is_some())
            {
                return Ok(tr.replace_with(0, tr.doc.content().size(), block.clone().into())?);
            }
            // The person may have deleted the block before this one meanwhile.
            let before = blocks[..index].iter().rev().map(|block| block.attrs().text("bid"));
            let before = before.chain(anchor).find(|id| find_block(&tr.doc, id).is_some());
            place_after(tr, before, block, by, page.claude().is_watched())
        });
        if let Err(error) = written {
            let error = super::fault(error);
            if index == 0 {
                return Err(error);
            }
            return refuse(format!(
                "Wrote {index} of {} blocks of \"{heading}\", then the page changed under the next \
                 one: {error}. Read the section again and continue from there.",
                blocks.len()
            ));
        }
        // Another Claude may write above it at the same time.
        working.at(page.live.cursor_of(|doc| {
            let (at, block) = find_block(doc, block.attrs().text("bid"))?;
            Some((at + 1, (at + block.size()).saturating_sub(1).max(at + 1)))
        }));
    }
    Ok(())
}

/// The first section with a heading, in any case.
fn find_section(doc: &Node, heading: &str) -> Option<Section> {
    let folded = |text: &str| squeeze(text).to_lowercase();
    let heading = folded(heading);
    let mut blocks = doc.content().with_offsets().filter(|(_, block)| block.name() == "heading");
    let (at, block) = blocks.find(|(_, block)| folded(&block.all_text()) == heading)?;
    let end = blocks.next().map_or(doc.content().size(), |(next, _)| next);
    let body = Range { from: at + block.size(), to: end };
    Some(Section { id: block.attrs().text("bid").into(), body })
}

/// The id of the last block of a section, which is its heading when it has nothing else.
fn last_block(doc: &Node, section: &Section) -> String {
    let blocks = doc.content().with_offsets();
    let blocks = blocks.filter(|(at, _)| (section.body.from..section.body.to).contains(at));
    blocks.last().map_or(section.id.clone(), |(_, block)| block.attrs().text("bid").into())
}

fn is_blank(doc: &Node, range: Range) -> bool {
    let mut is_blank = true;
    doc.visit_between(range.from, range.to, |Visit { node, .. }| {
        is_blank &= !node.is_text() && !node.is_leaf();
        is_blank
    });
    is_blank
}

/// The level of the heading of a new section: that of the section before it, but one below a title.
fn level_after(doc: &Node, after: Option<&str>) -> usize {
    let stop = after.and_then(|id| find_block(doc, id)).map(|(at, _)| at);
    let blocks =
        doc.content().with_offsets().take_while(|(at, _)| stop.is_none_or(|stop| *at <= stop));
    let heading = blocks.filter(|(_, block)| block.name() == "heading").last();
    heading.map_or(2, |(_, heading)| super::read::level(heading).max(2))
}

/// The block to write after when Claude names one: the last one of its section for a heading.
pub(super) fn end_of_section(doc: &Node, id: &str) -> Result<String> {
    let (at, block) = find_block(doc, id).ok_or_else(|| ToolError::new(unknown_block(id)))?;
    let is_top = doc.resolve(at).map_err(failed)?.depth() == 0;
    if block.name() != "heading" || !is_top {
        return Ok(id.into());
    }
    let level = super::read::level(block);
    let is_next = |block: &Node| block.name() == "heading" && super::read::level(block) <= level;
    let after = doc.content().with_offsets().filter(|(start, _)| *start > at);
    let last = after.take_while(|(_, block)| !is_next(block)).last();
    Ok(last.map_or(id.into(), |(_, block)| block.attrs().text("bid").into()))
}
