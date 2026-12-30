//! `move_blocks` and `take_back`: putting a passage elsewhere, and undoing what Claude did.

use super::sections::end_of_section;
use super::{
    Call, Mode, OneOrMore, Result, answer, assert_same, call_error, failed, refuse, suggestion,
    with_suggestion,
};
use canvas_engine::ToolOutput;
use doc_live::{Range, find_block, find_blocks, reject_suggestion, revisable, suggestion_ranges};
use doc_markdown::trim;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveBlocks {
    path: String,
    block_id: OneOrMore,
    after: String,
    #[serde(default)]
    reason: String,
    mode: Option<Mode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeBack {
    path: String,
    suggestion_id: Option<String>,
}

impl Call<'_> {
    pub async fn move_blocks(&self, args: MoveBlocks) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        let mode = page.decide(false, args.mode)?;
        if mode == Mode::Suggest && trim(&args.reason).is_empty() {
            return refuse("A suggestion needs a reason: one plain line shown in the margin.");
        }
        let node = page.node()?;
        let ids = args.block_id.into_vec();
        let (mut range, blocks) = find_blocks(&node, &ids).map_err(call_error)?;
        // A heading goes with its section.
        if let [heading] = &blocks[..]
            && heading.name() == "heading"
        {
            let last = end_of_section(&node, &ids[0])?;
            if let Some((at, block)) = find_block(&node, &last) {
                range = Range { from: range.from, to: at + block.size() };
            }
        }
        let to = match &*args.after {
            "start" => 0,
            "end" => node.content().size(),
            id => {
                let last = end_of_section(&node, id)?;
                let (at, block) = find_block(&node, &last).ok_or_else(|| failed("no block"))?;
                at + block.size()
            }
        };
        if revisable(&node, range).map_err(call_error)?.is_some() {
            return refuse(
                "Those blocks have an open suggestion of your own. Take it back with take_back, or wait \
                 for the person to decide, and move them then.",
            );
        }
        let by = (mode == Mode::Suggest).then(|| suggestion(&args.reason));
        page.change(by.as_ref(), |tr| {
            assert_same(&tr.doc, &node)?;
            doc_live::move_blocks(tr, range, to, by.as_ref())
        })?;
        let summary = json!({ "path": page.path, "mode": mode.name() });
        let text = match &by {
            Some(by) => format!("Suggested the move ({}). Comments go along.", by.id),
            None => "Moved, with the comments.".into(),
        };
        Ok(answer(with_suggestion(summary, by.as_ref()), text))
    }

    pub async fn take_back(&self, args: TakeBack) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        let Some(id) = args.suggestion_id.filter(|id| !id.is_empty()) else {
            // The one that the person talks with can also take back what others did that have ended.
            let writers = &self.canvas.writers;
            let is_own = |writer: &str| match &page.hand {
                Some(hand) => writer == hand.id(),
                None => writer.is_empty() || !writers.is_here(writer),
            };
            let text = match page.live.undo_claude_of(is_own) {
                Err(_) => {
                    return refuse(
                        "Another Claude has changed your words there since, and that would go too. Change them \
                         with propose_edit.",
                    );
                }
                Ok(Some(true)) => "Took back your last change. Call it again for the one before.",
                Ok(Some(false)) => "The person has changed what you wrote there, so it stays.",
                Ok(None) => "There is no change of yours to take back since the doc was opened.",
            };
            let left = page.live.undo_count(is_own);
            return Ok(answer(json!({ "path": page.path, "left": left }), text));
        };
        if let Some(hand) = &page.hand
            && page
                .live
                .suggestion(&id)
                .is_some_and(|open| open.author == doc_live::Author::claude())
            && page.live.maker(&id).as_deref() != Some(hand.id())
        {
            return refuse(format!(
                "{id} is a suggestion of another Claude. Leave it, and say in your report what is wrong with it."
            ));
        }
        page.change(None, |tr| {
            let open = suggestion_ranges(&tr.doc);
            let refuse = |text: String| Err(doc_live::Error::Call(text));
            match open.iter().find(|open| open.id == id) {
                None => refuse(format!("No open suggestion {id}.")),
                Some(open) if open.text("author") != "claude" => refuse(format!(
                    "{id} is not yours. Reply in its thread, or wait for the person to decide."
                )),
                Some(_) => Ok(reject_suggestion(tr, &id)?),
            }
        })?;
        let text = format!("Took back your suggestion {id}: the text stays as it was.");
        Ok(answer(json!({ "path": page.path, "suggestionId": id }), text))
    }
}
