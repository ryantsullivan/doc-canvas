//! The diagrams and Mermaid charts that the page shows.

use super::{Answer, Site, bad, conflict, field, json_of, missing, refuse, required, text_of};
use crate::charts::MAX_CHART;
use crate::diagrams::{Drawing, NoLabel, ROWS, file_of, revision, show, source_of};
use canvas_engine::axum::Json;
use canvas_engine::axum::body::Body;
use canvas_engine::axum::extract::{Query, State};
use canvas_engine::axum::http::StatusCode;
use canvas_engine::axum::response::{IntoResponse, Response};
use doc_live::{Live, find_block};
use doc_model::{Node, Visit};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::Arc;
use tokio::task::block_in_place;

type At = State<Arc<Site>>;

fn view(source: &str, drawing: &Drawing) -> Value {
    let mut view = json!({
        "ok": drawing.ok,
        "svg": drawing.svg,
        "width": drawing.width.clone().unwrap_or(0.into()),
        "height": drawing.height.clone().unwrap_or(0.into()),
        "labels": drawing.labels,
        "anchors": drawing.anchors,
        "issues": drawing.issues,
        "rev": revision(source),
    });
    if let Some(rows) = &drawing.rows {
        view["rows"] = rows.clone();
    }
    view
}

fn diagrams_in(node: &Node, mut each: impl FnMut(&Node)) {
    node.visit(|Visit { node, .. }| {
        if node.name() == "diagram" {
            each(node);
        }
        true
    });
}

impl Site {
    /// An open document, for one of its diagrams: only files that a block of it names are shown.
    fn with_diagram(&self, path: &str, file: &str) -> Answer<(String, Arc<Live>)> {
        if path.is_empty() || file.is_empty() {
            return bad("A doc path and a diagram file are required.");
        }
        let (path, live) = self.open_document(path)?;
        let mut is_named = false;
        diagrams_in(&live.node()?, |diagram| {
            let source = diagram.attrs().text("src");
            is_named |= file_of(&self.docs.workspace, &path, source) == Some(file);
        });
        if is_named {
            Ok((path, live))
        } else {
            missing("No diagram in that document uses that file.")
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Asked {
    doc: Option<String>,
    file: Option<String>,
}

/// The drawing of a diagram, with ids that are its own on the page.
pub async fn diagram(State(site): At, Query(asked): Query<Asked>) -> Answer {
    let file = required(asked.file, "file")?;
    let (path, _) = site.with_diagram(&required(asked.doc, "doc")?, &file)?;
    let Some(source) = site.diagrams.module(&path, &file)? else {
        return missing("That diagram has no module.");
    };
    let prefix = format!("dc-{}-", file.replace('.', "-"));
    let drawing = block_in_place(|| site.diagrams.draw(&source, Some(&prefix)));
    Ok(Json(view(&source, &drawing)))
}

/// The person changed the words of a label, or the rows that a diagram draws from.
pub async fn label(State(site): At, body: Body) -> Answer<Response> {
    let body = json_of(body).await?;
    let (label, text) = (text_of(&body, "label"), field::<String>(&body, "text"));
    let (Some(label), Some(text)) = (label, text) else {
        return bad("A label id and its text are required.");
    };
    if label == ROWS && text.len() > MAX_CHART {
        return bad("The rows are over 64 KB.");
    }
    if label != ROWS && text.encode_utf16().count() > 500 {
        return bad("A label is at most 500 characters.");
    }
    let file = text_of(&body, "file").unwrap_or_default();
    let (path, live) = site.with_diagram(&text_of(&body, "path").unwrap_or_default(), &file)?;
    let before = field::<String>(&body, "before");
    let changed = site.diagrams.set_label(&path, &file, &label, &text, before.as_deref()).await;
    let (source, drawing) = match changed {
        Ok(changed) => changed,
        Err(NoLabel::Missing(message)) => return missing(message),
        Err(NoLabel::Failed(error)) => return Err(error.into()),
    };
    if !drawing.ok {
        let view = Json(view(&source, &drawing));
        return Ok((StatusCode::UNPROCESSABLE_ENTITY, view).into_response());
    }
    live.end_draft();
    show(&live, &file, &source, &drawing);
    Ok(Json(json!({ "rev": revision(&source), "ok": true })).into_response())
}

/// Preview a chart.
pub async fn mermaid(State(site): At, body: Body) -> Answer<Response> {
    let body = json_of(body).await?;
    let Some(text) = field::<String>(&body, "text") else {
        return bad("The chart text is required.");
    };
    if text.len() > MAX_CHART {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, "The chart is over 64 KB.");
    }
    let block = text_of(&body, "block");
    Ok(Json(site.charts.preview(&text, block.as_deref()).await).into_response())
}

/// The text of a chart, or `None` when the block is no chart.
fn chart_in(node: &Node, bid: &str) -> Option<String> {
    let (_, block) = find_block(node, bid).filter(|(_, node)| node.name() == "codeBlock")?;
    let mut words = block.attrs().text("language").split(doc_markdown::is_space);
    let language = words.find(|word| !word.is_empty()).unwrap_or_default();
    language
        .eq_ignore_ascii_case("mermaid")
        .then(|| block.text_between(0, block.content().size(), "", ""))
}

/// Write the files of a diagram for a chart. The page puts it into the document itself, so that the
/// person can undo it.
pub async fn convert(State(site): At, body: Body) -> Answer<Response> {
    let body = json_of(body).await?;
    let (Some(path), Some(bid)) = (field::<String>(&body, "path"), text_of(&body, "bid")) else {
        return bad("A doc path and a block id are required.");
    };
    let (path, live) = site.open_document(&path)?;
    let node = live.node()?;
    let Some(text) = chart_in(&node, &bid) else {
        return conflict("That block is gone or is no longer a Mermaid chart.");
    };
    // What the person typed last can still be on its way.
    if field::<String>(&body, "text").is_some_and(|seen| seen != text) {
        return conflict("The chart changed while it was converted. Convert again.");
    }
    let mut taken = HashSet::new();
    diagrams_in(&node, |diagram| {
        taken.insert(diagram.attrs().text("id").to_owned());
    });
    match site.charts.make(&path, &text, &taken).await? {
        Ok(made) => {
            let source = source_of(&site.docs.workspace, &path, &made.id);
            let made = json!({ "id": made.id, "src": source, "alt": made.alt });
            Ok(Json(made).into_response())
        }
        Err(preview) => Ok((StatusCode::UNPROCESSABLE_ENTITY, Json(preview)).into_response()),
    }
}
