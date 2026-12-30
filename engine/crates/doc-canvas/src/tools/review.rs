//! The tools for suggestions, and for the states of a document.

use super::{Call, Result, answer, failed, refuse};
use crate::words::plural;
use canvas_engine::ToolOutput;
use doc_live::{
    ReviewState, accept_suggestion, is_claudes_name, list_suggestions, origin, reject_suggestion,
    settle_all,
};
use doc_markdown::trim;
use serde::Deserialize;
use serde_json::json;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Accept,
    Reject,
}

#[derive(Deserialize)]
pub struct Settle {
    path: String,
    action: Action,
    ids: Option<Vec<String>>,
    author: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ClaudeMode {
    Auto,
    Suggest,
    Direct,
}

#[derive(Deserialize)]
pub struct SetClaudeMode {
    path: String,
    mode: ClaudeMode,
}

#[derive(Deserialize)]
pub struct SetReviewState {
    path: String,
    state: String,
    decision: Option<String>,
}

impl Call<'_> {
    pub async fn settle(&self, args: Settle) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        let named = args.ids.filter(|ids| !ids.is_empty());
        let author =
            args.author.map(|name| if is_claudes_name(&name) { "claude".into() } else { name });
        let is_accept = args.action == Action::Accept;
        let ids = page.change(None, |tr| {
            let open = list_suggestions(&tr.doc);
            if let Some(ids) = named {
                let unknown = ids.iter().filter(|id| !open.iter().any(|open| open.id == **id));
                let unknown: Vec<_> = unknown.map(String::as_str).collect();
                if !unknown.is_empty() {
                    let message = format!("No open suggestion {}.", unknown.join(", "));
                    return Err(doc_live::Error::Call(message));
                }
                for id in &ids {
                    if is_accept { accept_suggestion(tr, id)? } else { reject_suggestion(tr, id)? }
                }
                return Ok(ids);
            }
            let by = |name: &str| author.as_deref().is_none_or(|author| author == name);
            let open = open.into_iter().filter(|open| by(&open.author));
            settle_all(tr, is_accept, author.as_deref())?;
            Ok(open.map(|open| open.id).collect())
        })?;
        if ids.is_empty() {
            let summary = json!({ "path": page.path, "settled": 0 });
            return Ok(answer(summary, "No open suggestions to settle."));
        }
        let (action, verb) =
            if is_accept { ("accept", "Accepted") } else { ("reject", "Rejected") };
        let summary =
            json!({ "path": page.path, "action": action, "settled": ids.len(), "ids": ids });
        Ok(answer(summary, format!("{verb} {}.", plural(ids.len(), "suggestion"))))
    }

    pub async fn set_claude_mode(&self, args: SetClaudeMode) -> Result<ToolOutput> {
        let page = self.page(&args.path).await?;
        let mode = match args.mode {
            ClaudeMode::Auto => "auto",
            ClaudeMode::Suggest => "suggest",
            ClaudeMode::Direct => "direct",
        };
        page.live.set_meta("claudeMode", &json!(mode), origin::CLAUDE_META);
        let summary = json!({ "path": page.path, "claudeMode": mode });
        Ok(answer(summary, format!("Claude mode is now {mode}.")))
    }

    pub async fn set_review_state(&self, args: SetReviewState) -> Result<ToolOutput> {
        let page = self.savable(&args.path).await?;
        let Some(state) = ReviewState::from_name(&args.state) else {
            return refuse(format!("There is no review state \"{}\".", args.state));
        };
        let decision = args.decision.as_deref().map(trim).filter(|decision| !decision.is_empty());
        let by = decision.map(|decision| (decision, "AI"));
        page.live.set_review_state(state, by, origin::CLAUDE_META);
        let key = canvas_engine::doc_key(crate::KIND, &page.path);
        self.engine.docs.flush(&key).await.map_err(failed)?;
        let decisions = page.live.meta("decisions").as_array().map_or(0, Vec::len);
        let summary =
            json!({ "path": page.path, "reviewState": state.name(), "decisions": decisions });
        let recorded = if decision.is_some() { " Decision recorded." } else { "" };
        Ok(answer(summary, format!("{} is now {}.{recorded}", page.path, state.name())))
    }
}
