//! What the person decides about the source of a fact.

use super::{Answer, Site, bad, json_of, missing, needed, text_of};
use canvas_engine::axum::Json;
use canvas_engine::axum::body::Body;
use canvas_engine::axum::extract::State;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::task::block_in_place;

/// Keep a fact as its source says it now, give it another source, or forget it.
pub async fn decide(State(site): State<Arc<Site>>, body: Body) -> Answer<Json<Value>> {
    let body = json_of(body).await?;
    let (path, live) = site.open_document(&needed(&body, "doc")?)?;
    let id = needed(&body, "id")?;
    let action = needed(&body, "action")?;
    block_in_place(|| {
        let facts = &site.facts;
        let all = facts.read(&path)?;
        let Some(fact) = all.iter().find(|fact| fact.id == id) else {
            return missing("That fact is not there any more.");
        };
        let source = match (&*action, &fact.source) {
            ("remove", _) => None,
            ("keep", Some(source)) => match facts.as_it_is(&path, &source.at) {
                Ok(source) => Some(source),
                Err(why) => return bad(format!("{why} Give it another source.")),
            },
            ("source", _) => {
                let given = needed(&body, "source")?;
                let words = text_of(&body, "words").unwrap_or_default();
                match facts.source(&path, given.trim(), &words) {
                    Ok(source) => Some(source),
                    Err(why) => return bad(why),
                }
            }
            _ => return bad("action is keep, source or remove."),
        };
        facts.change(&path, &live, |facts| {
            match source {
                Some(source) => {
                    let fact = facts.iter_mut().find(|fact| fact.id == id);
                    fact.into_iter().for_each(|fact| fact.source = Some(source.clone()));
                }
                None => facts.retain(|fact| fact.id != id),
            }
            Ok(())
        })?;
        Ok(Json(json!({ "ok": true })))
    })
}
