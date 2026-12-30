//! The download of a document as a Word file or as a page for reviewers.

use super::{Answer, Site, bad, bytes_of, conflict, required};
use crate::exports::{Format, View, name};
use canvas_engine::axum::Json;
use canvas_engine::axum::body::Body;
use canvas_engine::axum::extract::{Query, State};
use canvas_engine::axum::http::{HeaderValue, StatusCode, header};
use canvas_engine::axum::response::{IntoResponse, Response};
use canvas_engine::yrs::updates::decoder::Decode;
use canvas_engine::yrs::{Doc, ReadTxn, Snapshot, Transact};
use canvas_engine::{LiveDoc, doc_key};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tokio::task::block_in_place;
use tokio::time::{Instant, timeout_at};

const MAX_SNAPSHOT: usize = 8 * 1024 * 1024;
/// How long to wait for what the person typed last.
const PATIENCE: Duration = Duration::from_secs(3);

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Asked {
    doc: Option<String>,
    format: Option<String>,
    suggestions: Option<String>,
    anyway: String,
}

fn named<T: DeserializeOwned>(name: &str) -> Option<T> {
    serde_json::from_value(Value::from(name)).ok()
}

/// Whether a document has everything that a page had: what was written, and what was removed.
fn has_all(doc: &Doc, page: &Snapshot) -> bool {
    let here = doc.transact().snapshot();
    let is_written =
        page.state_map.iter().all(|(client, clock)| here.state_map.get(client) >= *clock);
    is_written && page.delete_set.diff(&here.delete_set).is_empty()
}

async fn catch_up(live: &LiveDoc, page: &Snapshot) -> bool {
    let until = Instant::now() + PATIENCE;
    let mut changes = live.subscribe();
    loop {
        if has_all(live.doc(), page) {
            return true;
        }
        if timeout_at(until, changes.recv()).await.is_err() {
            return false;
        }
    }
}

pub async fn export(
    State(site): State<Arc<Site>>,
    Query(asked): Query<Asked>,
    body: Body,
) -> Answer<Response> {
    let Some(format) = named::<Format>(&required(asked.format, "format")?) else {
        return bad("format is docx or html.");
    };
    let view = match asked.suggestions.as_deref().map(named::<View>) {
        None => format.default_view(),
        Some(Some(view)) => view,
        Some(None) => return bad("suggestions is original, accepted or tracked."),
    };
    let (path, live) = site.open_document(&required(asked.doc, "doc")?)?;
    let page = bytes_of(body, MAX_SNAPSHOT).await?;
    if !page.is_empty() {
        let Ok(page) = Snapshot::decode_v1(&page) else {
            return bad("The body is a Yjs snapshot of the page, or empty.");
        };
        let shared = site.engine.docs.get(&doc_key(crate::KIND, &path));
        if let Some(shared) = shared
            && !catch_up(&shared, &page).await
        {
            let message = "Your last edits have not reached the studio yet. Try again in a moment.";
            return conflict(message);
        }
    }
    if live.has_conflict() {
        return conflict("This document has conflict markers. Resolve them before exporting.");
    }
    if asked.anyway != "1" {
        let checks = block_in_place(|| site.exports.check(&path, &live))?;
        let blockers = checks.findings.iter().filter(|finding| finding.severity == "error");
        let blockers: Vec<_> = blockers
            .map(|finding| {
                json!({
                    "message": finding.message,
                    "quote": finding.quote,
                    "blockId": finding.block_id,
                })
            })
            .collect();
        if !blockers.is_empty() {
            let count = match blockers.len() {
                1 => "a problem".into(),
                count => format!("{count} problems"),
            };
            let error = format!("The checks found {count} to fix before sharing.");
            let answer = json!({ "error": error, "blockers": blockers });
            return Ok((StatusCode::CONFLICT, Json(answer)).into_response());
        }
    }
    let author = site.docs.history.person().await;
    let export = block_in_place(|| {
        site.exports.export(&path, &live, format, view, &site.engine, author.as_deref())
    })?;
    Ok(download(&name(&path, format), format, export.bytes))
}

/// A file that the browser saves under a name, and never shows as a page of the canvas.
fn download(name: &str, format: Format, bytes: Vec<u8>) -> Response {
    let is_plain = |c: char| matches!(c, ' '..='~') && c != '"' && c != '\\';
    let plain: String = name.chars().map(|c| if is_plain(c) { c } else { '_' }).collect();
    let full = crate::history::encode(name);
    let place = format!("attachment; filename=\"{plain}\"; filename*=UTF-8''{full}");
    let mut response = Body::from(bytes).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(format.media_type()));
    if let Ok(place) = HeaderValue::from_str(&place) {
        headers.insert(header::CONTENT_DISPOSITION, place);
    }
    // Its own scripts never run here, should a browser show it after all.
    let policy = HeaderValue::from_static("sandbox; default-src 'none'");
    headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    response
}
