//! What the page asks for over HTTP, under `/api/doc`. The addresses and answers are those of `ROUTES`
//! in `packages/core/src/protocol.ts`. The engine has checked the token, the host and the origin.

mod documents;
mod drawings;
mod export;
mod facts;
mod files;
mod style;

pub use files::media_type;

use crate::charts::Charts;
use crate::diagrams::Diagrams;
use crate::docs::Docs;
use crate::exports::Exports;
use crate::facts::Facts;
use crate::frame::Frame;
use crate::home::Refused;
use crate::kits::Kits;
use crate::style::Style;
use crate::workspace::PathError;
use canvas_engine::axum::body::{Body, Bytes, to_bytes};
use canvas_engine::axum::extract::Request;
use canvas_engine::axum::http::{HeaderValue, StatusCode, header};
use canvas_engine::axum::middleware::{self, Next};
use canvas_engine::axum::response::{IntoResponse, Response};
use canvas_engine::axum::routing::{get, post};
use canvas_engine::axum::{Json, Router};
use canvas_engine::{Engine, doc_key};
use doc_live::Live;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io::Write;
use std::sync::{Arc, Mutex};

const MAX_JSON: usize = 1024 * 1024;

/// What answers the page.
pub struct Site {
    pub engine: Arc<Engine>,
    pub docs: Arc<Docs>,
    pub diagrams: Arc<Diagrams>,
    pub charts: Arc<Charts>,
    pub exports: Arc<Exports>,
    pub facts: Arc<Facts>,
    pub style: Arc<Style>,
    pub frame: Arc<Frame>,
    pub kits: Kits,
    /// The documents whose git conflicts are being resolved now.
    pub resolving: Mutex<HashSet<String>>,
}

/// Why a request was not done: a status, and a sentence for the person.
#[derive(Debug)]
pub struct Refusal(StatusCode, String);

type Answer<T = Json<Value>> = Result<T, Refusal>;

fn refuse<T>(status: StatusCode, message: impl Into<String>) -> Answer<T> {
    Err(Refusal(status, message.into()))
}

fn bad<T>(message: impl Into<String>) -> Answer<T> {
    refuse(StatusCode::BAD_REQUEST, message)
}

fn missing<T>(message: impl Into<String>) -> Answer<T> {
    refuse(StatusCode::NOT_FOUND, message)
}

fn conflict<T>(message: impl Into<String>) -> Answer<T> {
    refuse(StatusCode::CONFLICT, message)
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

/// Something that the person can do nothing about.
fn failed(error: impl std::fmt::Display) -> Refusal {
    let _ = writeln!(std::io::stderr(), "[doc-canvas] a request of the page failed: {error}");
    let message = "Something went wrong in the canvas. Try again.";
    Refusal(StatusCode::INTERNAL_SERVER_ERROR, message.into())
}

impl From<anyhow::Error> for Refusal {
    fn from(error: anyhow::Error) -> Self {
        failed(error)
    }
}

impl From<std::io::Error> for Refusal {
    fn from(error: std::io::Error) -> Self {
        failed(error)
    }
}

impl From<doc_live::Fault> for Refusal {
    fn from(error: doc_live::Fault) -> Self {
        failed(error)
    }
}

impl From<PathError> for Refusal {
    fn from(error: PathError) -> Self {
        Self(StatusCode::BAD_REQUEST, error.to_string())
    }
}

impl From<Refused> for Refusal {
    fn from(why: Refused) -> Self {
        match why {
            Refused::Because(sentence) => Self(StatusCode::CONFLICT, sentence),
            Refused::Failed(error) => match error.downcast::<PathError>() {
                Ok(error) => error.into(),
                Err(error) => failed(error),
            },
        }
    }
}

pub fn routes(site: Site) -> Router {
    Router::new()
        .route("/workspace", get(documents::workspace))
        .route("/home", get(documents::home))
        .route("/copy", post(documents::copy))
        .route("/delete", post(documents::delete))
        .route("/undelete", post(documents::undelete))
        .route("/docs", post(documents::create))
        .route("/exists", get(documents::exists))
        .route("/search", get(documents::search))
        .route("/templates", get(documents::templates))
        .route("/backlinks", get(documents::backlinks))
        .route("/claude/undo", post(documents::undo_claude))
        .route("/history", get(documents::versions))
        .route("/history/version", get(documents::version))
        .route("/history/restore", post(documents::restore))
        .route("/review", post(documents::review))
        .route("/conflict", post(documents::resolve_conflict))
        .route("/export", post(export::export))
        .route("/fact", post(facts::decide))
        .route("/rule", post(style::rule))
        .route("/rejected", post(style::rejected))
        .route("/diagram", get(drawings::diagram))
        .route("/diagram/label", post(drawings::label))
        .route("/mermaid", post(drawings::mermaid))
        .route("/mermaid/convert", post(drawings::convert))
        .route("/kits", get(files::kits).post(files::choose_kit))
        .route("/kits/{id}/{*path}", get(files::kit_file))
        .route("/files/{*path}", get(files::repository_file))
        .route("/assets", post(files::add_asset))
        .fallback(async || missing::<()>("Not found."))
        .method_not_allowed_fallback(async || missing::<()>("Not found."))
        .layer(middleware::from_fn(with_headers))
        .with_state(Arc::new(site))
}

/// Nothing here is a page of its own, and nothing that changes is kept by the browser.
async fn with_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    for (name, value) in [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CACHE_CONTROL, "no-store"),
        (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox"),
        (header::HeaderName::from_static("cross-origin-resource-policy"), "same-origin"),
    ] {
        headers.entry(name).or_insert(HeaderValue::from_static(value));
    }
    response
}

async fn bytes_of(body: Body, max: usize) -> Answer<Bytes> {
    let too_large = "That file is too large.";
    to_bytes(body, max).await.or_else(|_| refuse(StatusCode::PAYLOAD_TOO_LARGE, too_large))
}

/// The JSON of a request. A field of the wrong kind counts as one that is not there.
async fn json_of(body: Body) -> Answer<Value> {
    let bytes = bytes_of(body, MAX_JSON).await?;
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_slice(&bytes).or_else(|_| bad("The request body is not valid JSON."))
}

/// A field of a request that has a value of the right kind.
fn field<T: DeserializeOwned>(body: &Value, name: &str) -> Option<T> {
    T::deserialize(body.get(name)?.clone()).ok()
}

/// A text of a request that is not empty.
fn text_of(body: &Value, name: &str) -> Option<String> {
    field(body, name).filter(|text: &String| !text.is_empty())
}

/// The start of a text, as long as JavaScript counts it.
fn start_of(text: &str, length: usize) -> &str {
    &text[..doc_model::text::byte(text, length)]
}

/// A text that a request must have.
fn needed(body: &Value, name: &str) -> Answer<String> {
    match text_of(body, name) {
        Some(text) => Ok(text),
        None => bad(format!("The {name} is required.")),
    }
}

fn required(value: Option<String>, name: &str) -> Answer<String> {
    match value.filter(|value| !value.is_empty()) {
        Some(value) => Ok(value),
        None => bad(format!("The {name} parameter is required.")),
    }
}

impl Site {
    /// A document that is open, and its path.
    fn open_document(&self, path: &str) -> Answer<(String, Arc<Live>)> {
        let path = self.docs.workspace.document(path)?;
        match self.docs.get(&path) {
            Some(live) => Ok((path, live)),
            None => missing("That document is not open."),
        }
    }

    /// A document, opened when it is not open yet.
    async fn open(&self, path: &str) -> Answer<Arc<Live>> {
        self.docs.workspace.resolve_real(path)?;
        self.engine.docs.open(&doc_key(crate::KIND, path)).await?;
        self.docs.get(path).ok_or_else(|| failed("the document did not open"))
    }

    /// Write what changed now.
    async fn save(&self, path: &str) -> Answer<()> {
        Ok(self.engine.docs.flush(&doc_key(crate::KIND, path)).await?)
    }
}
