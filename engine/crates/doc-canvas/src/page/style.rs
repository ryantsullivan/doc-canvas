//! What the person decides about how Claude writes.

use super::{Answer, Site, bad, field, json_of, missing, needed, text_of};
use crate::style::Rejected;
use canvas_engine::axum::Json;
use canvas_engine::axum::body::Body;
use canvas_engine::axum::extract::State;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::task::block_in_place;

/// At most this many of the suggestions that were rejected at once.
const AT_ONCE: usize = 10;

/// Agree to a rule that Claude offered, or not.
pub async fn rule(State(site): State<Arc<Site>>, body: Body) -> Answer<Json<Value>> {
    let body = json_of(body).await?;
    let id = needed(&body, "id")?;
    let rule = match &*needed(&body, "action")? {
        "agree" => Some(needed(&body, "rule")?),
        "refuse" => None,
        _ => return bad("action is agree or refuse."),
    };
    if rule.as_ref().is_some_and(|rule| rule.trim().is_empty()) {
        return bad("The rule is empty.");
    }
    if rule.is_some() && !site.style.is_writable() {
        return bad(format!(
            "{} is not saved as UTF-8 text, and writing to it could damage it. Convert it first.",
            crate::style::FILE
        ));
    }
    match block_in_place(|| site.style.answer(&id, rule.as_deref()))? {
        Some(()) => Ok(Json(json!({ "file": crate::style::FILE }))),
        None => missing("That rule was answered already."),
    }
}

/// Suggestions of Claude's that the person rejected.
pub async fn rejected(State(site): State<Arc<Site>>, body: Body) -> Answer<Json<Value>> {
    let body = json_of(body).await?;
    let (path, _) = site.open_document(&needed(&body, "doc")?)?;
    let list: Vec<Value> = field(&body, "suggestions").unwrap_or_default();
    let list = list.iter().take(AT_ONCE).filter_map(|one| {
        let text = |name: &str| text_of(one, name).unwrap_or_default();
        serde_json::from_value::<Rejected>(json!({
            "id": text_of(one, "id")?,
            "before": text("before"),
            "after": text("after"),
            "reason": text("reason"),
        }))
        .ok()
    });
    let list = list.collect();
    block_in_place(|| site.style.rejected(&path, list))?;
    Ok(Json(json!({ "ok": true })))
}
