//! `propose_edit`: changing text that is there.

use super::read::block_at;
use super::{
    Call, Mode, OneOrMore, Page, Result, Rewritten, answer, assert_same, call_error, refuse,
    replaced, with_suggestion,
};
use canvas_engine::ToolOutput;
use doc_live::{
    Revised, Reworded, blocks_from_markdown, find_blocks, find_quote, inline_for, replace_blocks,
    replace_inline, revisable, reword, suggestion_ranges, with_formats_of, with_ids_of,
};
use doc_markdown::trim;
use doc_model::{Node, Transform};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposeEdit {
    path: String,
    find: Option<String>,
    block_id: Option<OneOrMore>,
    replace: String,
    #[serde(default)]
    reason: String,
    mode: Option<Mode>,
}

impl Call<'_> {
    pub async fn propose_edit(&self, args: ProposeEdit) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        let find = args.find.filter(|find| !find.is_empty());
        match (&find, &args.block_id) {
            (None, None) => return refuse("Give find (an exact quote) or blockId."),
            (Some(_), Some(_)) => return refuse("Give find or blockId, not both."),
            _ => {}
        }
        let mode = page.decide(false, args.mode)?;
        if mode == Mode::Suggest && trim(&args.reason).is_empty() {
            return refuse("A suggestion needs a reason: one plain line shown in the margin.");
        }
        let node = page.node()?;
        let (range, content, is_inline) = if let Some(ids) = args.block_id {
            let (range, _) = find_blocks(&node, &ids.into_vec()).map_err(call_error)?;
            let parent = node.resolve(range.from).map_err(super::failed)?;
            let container = Some(parent.parent().name()).filter(|name| *name != "doc");
            let blocks = blocks_from_markdown(&args.replace, container);
            (range, blocks.map(|blocks| with_ids_of(&node, range, blocks)), false)
        } else {
            let find = find.as_deref().unwrap_or_default();
            let range = find_quote(&node, find);
            let range = match range.and_then(|range| revisable(&node, range).map(|_| range)) {
                Ok(range) => range,
                // It can be what Claude suggested itself.
                Err(error) => {
                    let own = reword(&node, find, &args.replace).map_err(call_error)?;
                    let own = own.ok_or_else(|| call_error(error))?;
                    return reword_own(&page, &node, &own, &args.reason);
                }
            };
            let content = inline_for(&node, range, &args.replace)
                .and_then(|content| with_formats_of(&node, range, find, content));
            (range, content, true)
        };
        let content = content.map_err(call_error)?;
        let revised = revisable(&node, range).map_err(call_error)?;
        let by = (mode == Mode::Suggest).then(|| page.revision_of(revised.as_ref(), &args.reason));

        let status = if by.is_some() { "Suggesting an edit" } else { "Editing" };
        let _working = page.claude().work(status, Some((range.from, range.to)));
        let written = page.rewrite(&node, range, revised.as_ref(), by.as_ref(), |tr, range| {
            if is_inline {
                replace_inline(tr, range, &content, by.as_ref())
            } else {
                replace_blocks(tr, range, content.nodes(), by.as_ref())
            }
        })?;
        let changes = match written {
            Rewritten::Changed(changes) => changes,
            Rewritten::TakenBack(id) => {
                let summary = json!({ "path": page.path, "changed": true });
                let what = if revised.as_ref().is_some_and(Revised::is_part) {
                    "this part of "
                } else {
                    ""
                };
                let text =
                    format!("Took back {what}your suggestion {id}: the text stays as it was.");
                return Ok(answer(summary, text));
            }
            Rewritten::Same => {
                let text = "That text already reads that way; nothing changed.";
                return Ok(answer(json!({ "path": page.path, "changed": false }), text));
            }
        };
        let mut summary = json!({ "path": page.path, "mode": mode.name(), "changes": changes });
        summary = with_suggestion(summary, by.as_ref());
        summary["blockId"] = block_at(&page.node()?, range.from).into();
        let mut text = match &by {
            Some(by) if revised.is_some() => {
                format!(
                    "Revised your open suggestion ({}). The person accepts or rejects it.",
                    by.id
                )
            }
            Some(by) => {
                format!("Suggested ({}). The person accepts or rejects it in the canvas.", by.id)
            }
            None => "Changed directly.".into(),
        };
        if let Some(revised) = &revised {
            text = format!("{text} {}", replaced(&node, revised));
        }
        Ok(answer(summary, text))
    }
}

/// Change words that are only there with an open suggestion of Claude's own, which stays one suggestion.
fn reword_own(page: &Page, node: &Node, own: &Reworded, reason: &str) -> Result<ToolOutput> {
    let by = page.open_suggestion(own.id(), reason);
    let range = own.range();
    let _working = page.claude().work("Suggesting an edit", Some((range.from, range.to)));
    let mut trial = Transform::new(node.clone());
    let changes = own.apply(&mut trial, &by).map_err(call_error)?;
    let is_open = suggestion_ranges(&trial.doc).iter().any(|open| open.id == by.id);
    if changes == 0 && is_open {
        let text = "That text already reads that way; nothing changed.";
        return Ok(answer(json!({ "path": page.path, "changed": false }), text));
    }
    page.change(is_open.then_some(&by), |tr| {
        assert_same(&tr.doc, node)?;
        own.apply(tr, &by)
    })?;
    if !is_open {
        let summary = json!({ "path": page.path, "changed": true });
        let text = format!("Took back your suggestion {}: nothing of it is left.", by.id);
        return Ok(answer(summary, text));
    }
    let mut summary = json!({ "path": page.path, "mode": "suggest", "changes": changes });
    summary["blockId"] = block_at(&page.node()?, range.from).into();
    let text =
        format!("Changed those words of your open suggestion ({}). It keeps its reason.", by.id);
    Ok(answer(with_suggestion(summary, Some(&by)), text))
}
