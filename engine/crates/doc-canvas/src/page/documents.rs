//! The documents of the repository, their versions, reviews and git conflicts.

use super::{
    Answer, Site, bad, conflict, field, json_of, missing, needed, required, start_of, text_of,
};
use crate::history::Reason;
use crate::home;
use canvas_engine::axum::Json;
use canvas_engine::axum::body::Body;
use canvas_engine::axum::extract::{Query, State};
use canvas_engine::axum::http::HeaderMap;
use doc_live::{Choice, ReviewState, conflict_rev, is_claudes_name, origin, resolve_conflicts};
use doc_markdown::{Suggestions, trim};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::task::block_in_place;

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Asked {
    doc: Option<String>,
    id: Option<String>,
    /// `none` leaves the docs out of the workspace.
    docs: Option<String>,
    q: String,
}

type At = State<Arc<Site>>;

pub async fn workspace(
    State(site): At,
    Query(asked): Query<Asked>,
    headers: HeaderMap,
) -> Json<Value> {
    let root = site.docs.workspace.root().file_name().unwrap_or_default();
    let docs = match asked.docs.as_deref() {
        Some("none") => Vec::new(),
        _ => block_in_place(|| site.docs.list()),
    };
    Json(json!({
        "root": root.to_string_lossy(),
        "docs": docs,
        "frame": site.frame.address(&headers),
        "person": site.docs.history.person().await,
    }))
}

pub async fn home(State(site): At) -> Json<Value> {
    let (docs, deleted) =
        block_in_place(|| (home::list(&site.docs), home::list_deleted(&site.docs)));
    Json(json!({ "docs": docs, "deleted": deleted }))
}

pub async fn copy(State(site): At, body: Body) -> Answer {
    let path = site.docs.workspace.document(&needed(&json_of(body).await?, "path")?)?;
    let copy = block_in_place(|| home::copy(&site.docs, &path))?;
    Ok(Json(json!({ "path": copy })))
}

pub async fn delete(State(site): At, body: Body) -> Answer {
    let path = site.docs.workspace.document(&needed(&json_of(body).await?, "path")?)?;
    let id = home::delete(&site.docs, &site.engine.docs, &path).await?;
    Ok(Json(json!({ "id": id })))
}

pub async fn undelete(State(site): At, body: Body) -> Answer {
    let id = needed(&json_of(body).await?, "id")?;
    home::undelete(&site.docs, &site.engine.docs, &id).await?;
    Ok(Json(json!({})))
}

/// Make a document, or open one that is there.
pub async fn create(State(site): At, body: Body) -> Answer {
    let body = json_of(body).await?;
    let Some(path) = text_of(&body, "path") else { return bad("A path is required.") };
    let path = site.docs.workspace.document(&path)?;
    site.docs.workspace.resolve_real(&path)?;
    let is_exclusive = body["exclusive"] == true;
    // One that is open counts also when its file is gone: the next save writes it again.
    let is_open = site.docs.get(&path).is_some();
    let exists = || conflict(format!("There is already a document at {path}."));
    if is_open || site.docs.workspace.root().join(&path).exists() {
        if is_exclusive {
            return exists();
        }
    } else {
        let (template, title) = (text_of(&body, "template"), text_of(&body, "title"));
        let title = title.as_deref().map(|title| start_of(title, 300));
        let Some(text) = site.docs.template_text(template.as_deref(), &path, title) else {
            return bad(format!("No template named \"{}\"", template.unwrap_or_default()));
        };
        if !site.docs.create(&path, &text)? && is_exclusive {
            return exists();
        }
    }
    site.open(&path).await?;
    Ok(Json(json!({ "path": path })))
}

/// Whether an address of the page leads to a document, and why that cannot be opened.
pub async fn exists(State(site): At, Query(asked): Query<Asked>) -> Json<Value> {
    let workspace = &site.docs.workspace;
    let path = workspace.document(asked.doc.as_deref().unwrap_or_default()).ok().filter(|path| {
        site.docs.get(path).is_some()
            || workspace.resolve_real(path).is_ok_and(|file| file.is_file())
    });
    let mut answer = json!({ "exists": path.is_some() });
    if let Some(why) = path.and_then(|path| home::problem_of(&site.docs, &path)) {
        answer["problem"] = json!(why.problem);
    }
    Json(answer)
}

pub async fn search(State(site): At, Query(asked): Query<Asked>) -> Json<Value> {
    let results = block_in_place(|| site.docs.search(&asked.q, 50, 1));
    Json(json!({ "results": results }))
}

pub async fn templates(State(site): At) -> Json<Value> {
    let templates = site.docs.templates().into_iter().map(|template| {
        json!({
            "name": template.name,
            "title": template.title,
            "description": template.description,
            "text": template.text,
        })
    });
    Json(json!({ "templates": templates.collect::<Vec<_>>() }))
}

pub async fn backlinks(State(site): At, Query(asked): Query<Asked>) -> Answer {
    let path = site.docs.workspace.document(asked.doc.as_deref().unwrap_or_default())?;
    let backlinks = block_in_place(|| site.docs.backlinks(&path));
    Ok(Json(json!({ "backlinks": backlinks })))
}

/// Take back Claude's last change to a document, or bring back what was taken last.
pub async fn undo_claude(State(site): At, body: Body) -> Answer {
    let body = json_of(body).await?;
    let path = text_of(&body, "path").filter(|path| !path.is_empty());
    let Some(path) = path else { return missing("That document is not open.") };
    let (_, live) = site.open_document(&path)?;
    let is_redo = body["redo"] == true;
    let undone =
        block_in_place(|| if is_redo { Some(live.redo_claude()) } else { live.undo_claude() });
    let remaining = live.meta("claudeUndo").as_u64().unwrap_or_default();
    // Someone changed what Claude did, so there was a change to undo, and it stays.
    if undone == Some(false) && !is_redo {
        return Ok(Json(json!({ "undone": false, "stays": true, "remaining": remaining })));
    }
    Ok(Json(json!({ "undone": undone == Some(true), "remaining": remaining })))
}

pub async fn versions(State(site): At, Query(asked): Query<Asked>) -> Answer {
    let path = site.docs.workspace.document(&required(asked.doc, "doc")?)?;
    Ok(Json(json!({ "versions": site.docs.history.list(&path).await })))
}

pub async fn version(State(site): At, Query(asked): Query<Asked>) -> Answer {
    let path = site.docs.workspace.document(&required(asked.doc, "doc")?)?;
    let id = required(asked.id, "id")?;
    match site.docs.history.read(&path, &id).await {
        Some(markdown) => Ok(Json(json!({ "markdown": markdown }))),
        None => missing("No such version."),
    }
}

/// Bring back a version, and keep a snapshot of how the document was.
pub async fn restore(State(site): At, body: Body) -> Answer {
    let body = json_of(body).await?;
    let (Some(path), Some(id)) = (text_of(&body, "path"), text_of(&body, "id")) else {
        return bad("A path and a version id are required.");
    };
    let path = site.docs.workspace.document(&path)?;
    site.docs.workspace.resolve_real(&path)?;
    let Some(text) = site.docs.history.read(&path, &id).await else {
        return missing("No such version.");
    };
    if site.docs.get(&path).is_none() {
        // The file can be gone since.
        site.docs.create(&path, "")?;
    }
    let live = site.open(&path).await?;
    if live.has_conflict() {
        return conflict("Resolve the git conflict in this document first.");
    }
    if live.is_not_utf8() {
        return conflict("The file is no longer UTF-8 text. Convert it to UTF-8 first.");
    }
    let suggestions = site.docs.history.suggestions(&path, &id);
    let mark = text_of(&body, "mark");
    let snapshot = block_in_place(|| -> Answer<_> {
        let before = live.markdown(Suggestions::Original)?;
        let open = live.suggestion_files()?;
        live.replace_all(&text, &suggestions, mark.as_deref())?;
        Ok(site.docs.history.keep(&path, &before, Reason::Restore, &open)?)
    })?;
    site.save(&path).await?;
    Ok(Json(json!({ "restored": true, "snapshot": snapshot.map(|version| version.id) })))
}

/// Set the state of the review, or record a decision, or both.
pub async fn review(State(site): At, body: Body) -> Answer {
    let body = json_of(body).await?;
    let Some(path) = text_of(&body, "path") else { return bad("A path is required.") };
    let state = match body.get("state") {
        None => None,
        Some(state) => match state.as_str().and_then(ReviewState::from_name) {
            Some(state) => Some(state),
            None => return bad("state must be draft, in-review or approved."),
        },
    };
    let decision: String = field(&body, "decision").unwrap_or_default();
    let decision = trim(&decision);
    if body.get("decision").is_some() && decision.is_empty() {
        return bad("A decision needs some text.");
    }
    if state.is_none() && decision.is_empty() {
        return bad("Give a state, a decision, or both.");
    }
    let (path, live) = site.open_document(&path)?;
    let by: String = field(&body, "by").unwrap_or_default();
    // Claude's own decisions only come from its tools.
    let by = Some(start_of(trim(&by), 80));
    let by = by.filter(|name| !name.is_empty() && !is_claudes_name(name));
    let by = by.unwrap_or("Someone");
    let decision = Some(start_of(decision, 2000)).filter(|text| !text.is_empty());
    let state = state.unwrap_or_else(|| live.review_state());
    live.set_review_state(state, decision.map(|text| (text, by)), origin::PERSON);
    site.save(&path).await?;
    let decisions = live.meta("decisions");
    Ok(Json(json!({ "state": state.name(), "decisions": decisions })))
}

/// Write the sides that the person chose for the git conflicts in a file.
pub async fn resolve_conflict(State(site): At, body: Body) -> Answer {
    let body = json_of(body).await?;
    let Some(path) = text_of(&body, "path") else { return bad("A path is required.") };
    let choice = |choice: &Value| match choice.as_str()? {
        "ours" => Some(Choice::Ours),
        "theirs" => Some(Choice::Theirs),
        "both" => Some(Choice::Both),
        _ => None,
    };
    let choices = body["choices"].as_array().and_then(|list| list.iter().map(choice).collect());
    let choices: Option<Vec<Choice>> = choices;
    let Some(choices) = choices else {
        return bad("choices is a list of ours, theirs or both, one per conflict.");
    };
    let Some(expected) = body["expected"].as_str() else {
        return bad("expected is the conflictRev the choices were made on.");
    };
    let (path, live) = site.open_document(&path)?;
    // One at a time: a second one would find the same conflicts before the first has written.
    if !site.resolving.lock().unwrap().insert(path.clone()) {
        return conflict("This conflict is being resolved already.");
    }
    let resolved = block_in_place(|| {
        let text = live.meta("conflictText");
        let Some(text) = text.as_str().filter(|_| live.has_conflict()) else {
            return conflict("This document has no conflict to resolve.");
        };
        // Git or an editor can have written the file since.
        let on_disk = std::fs::read(site.docs.workspace.root().join(&path)).ok();
        if conflict_rev(text) != expected || on_disk.as_deref() != Some(text.as_bytes()) {
            return conflict("The file changed since these choices were made. Choose again.");
        }
        match resolve_conflicts(text, &choices) {
            Ok(resolved) => Ok(live.resolve_conflict(&resolved)?),
            Err(error) => bad(error.to_string()),
        }
    });
    site.resolving.lock().unwrap().remove(&path);
    resolved?;
    Ok(Json(json!({ "resolved": true })))
}
