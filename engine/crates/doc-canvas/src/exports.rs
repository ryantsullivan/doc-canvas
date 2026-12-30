//! The checks before an export, the exports to Word and to a page for reviewers, and the reviews that
//! come back. What they do is in `packages/export`; this gives it the files that it asks for.

use crate::charts::Charts;
use crate::diagrams::Diagrams;
use crate::docs::Docs;
use crate::facts::Facts;
use crate::scripts::{Kept, Scripts};
use crate::word;
use crate::workspace::{is_markdown, linked};
use crate::zip::zip;
use anyhow::Context;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use canvas_engine::embed::{EmbedRef, EmbedView};
use canvas_engine::render::svg_to_png;
use canvas_engine::{Engine, link_target};
use doc_live::{Anchor, Live, suggestion_ranges};
use doc_scripts::Failure;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// Of a file that goes into an export.
const MAX_FILE: u64 = 25 * 1024 * 1024;
/// A long document with many pictures takes a while.
const LIMIT: Duration = Duration::from_secs(120);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Docx,
    Html,
}

/// What an export does with open suggestions.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum View {
    Original,
    Accepted,
    Tracked,
}

impl Format {
    pub fn media_type(self) -> &'static str {
        match self {
            Self::Docx => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            Self::Html => "text/html; charset=utf-8",
        }
    }

    pub fn default_view(self) -> View {
        if self == Self::Docx { View::Original } else { View::Tracked }
    }
}

/// The name of the file of an export: that of the document, with another ending.
pub fn name(document: &str, format: Format) -> String {
    let name = document.rsplit_once('/').map_or(document, |(_, name)| name);
    let name = name.rsplit_once('.').map_or(name, |(name, _)| name);
    let ending = if format == Format::Docx { "docx" } else { "html" };
    format!("{name}.{ending}")
}

pub struct Export {
    pub bytes: Vec<u8>,
    /// Of a page for reviewers. It comes back in their reviews.
    pub id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Finding {
    pub severity: String,
    pub rule: String,
    /// The block at the top of the document that it is in, or empty.
    pub block_id: String,
    pub message: String,
    pub quote: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub target: String,
    #[serde(rename = "ref", skip_serializing_if = "String::is_empty")]
    pub reference: String,
    /// The way to its node, from the top.
    #[serde(skip_serializing)]
    at: Vec<usize>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Checks {
    pub ok: bool,
    pub summary: String,
    pub findings: Vec<Finding>,
}

impl Checks {
    pub fn count(&self, severity: &str) -> usize {
        self.findings.iter().filter(|finding| finding.severity == severity).count()
    }
}

/// What a review changes in the threads of a document.
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Review {
    pub reviewer: String,
    pub export_id: String,
    /// Every thread, as it is after the review.
    pub threads: Vec<Value>,
    pub added: Vec<Value>,
    pub skipped: Vec<Skipped>,
    pub status_changed: Vec<String>,
    pub applied_status: Vec<String>,
}

impl Review {
    /// A thread as it is after the review.
    pub fn thread(&self, id: &str) -> Option<&Value> {
        self.threads.iter().find(|thread| thread["id"] == id)
    }

    pub fn anchor(&self, id: &str) -> Option<Anchor> {
        Anchor::deserialize(&self.thread(id)?["anchor"]).ok()
    }
}

#[derive(Debug, Deserialize)]
pub struct Skipped {
    pub id: String,
    pub reason: String,
}

pub struct Exports {
    docs: Arc<Docs>,
    diagrams: Arc<Diagrams>,
    charts: Arc<Charts>,
    scripts: Arc<Scripts>,
    facts: Arc<Facts>,
}

impl Exports {
    pub fn new(
        docs: Arc<Docs>,
        diagrams: Arc<Diagrams>,
        charts: Arc<Charts>,
        scripts: Arc<Scripts>,
        facts: Arc<Facts>,
    ) -> Self {
        Self { docs, diagrams, charts, scripts, facts }
    }

    fn call(
        &self,
        name: &str,
        args: Value,
        answer: impl FnMut(&str, Value) -> Value,
    ) -> Result<Value, Failure> {
        self.scripts.call(Kept::Exports, name, args, LIMIT, answer)
    }

    /// Look for what is wrong with a document before others get it.
    pub fn check(&self, path: &str, live: &Live) -> anyhow::Result<Checks> {
        let node = live.node()?;
        // The record of one that was just accepted or rejected goes with the next save.
        let ranges = suggestion_ranges(&node);
        let mut open = live.suggestions();
        open.retain(|known| ranges.iter().any(|range| known["id"] == *range.id));
        let facts = self.facts.all(path, live)?.into_iter().map(|(fact, state)| {
            let mut fact = json!(fact);
            fact["state"] = json!(state);
            fact
        });
        let facts: Vec<_> = facts.collect();
        let args = json!({
            "doc": node.to_json(),
            "frontmatter": live.frontmatter(),
            "path": path,
            "threads": live.threads(),
            "suggestions": open,
            "facts": facts,
        });
        let checks = self.call("check", args, |name, args| {
            let path = args.as_str().unwrap_or_default();
            match name {
                "exists" => self.exists(path).into(),
                "document" => self.document(path).unwrap_or_default(),
                _ => Value::Null,
            }
        })?;
        let mut checks: Checks = serde_json::from_value(checks)?;
        for finding in &mut checks.findings {
            let block = finding.at.first().and_then(|index| node.children().get(*index));
            finding.block_id = block.map_or("", |block| block.attrs().text("bid")).into();
        }
        Ok(checks)
    }

    /// A document that is open counts as it is now, saved or not.
    fn open(&self, path: &str) -> Option<Arc<Live>> {
        self.docs.get(path).filter(|live| !live.has_conflict())
    }

    /// A file or a folder in the repository, also after links.
    fn real(&self, path: &str) -> Option<(PathBuf, fs::Metadata)> {
        let real = self.docs.workspace.resolve_real(path).ok()?.canonicalize().ok()?;
        let about = fs::metadata(&real).ok()?;
        Some((real, about)).filter(|(_, about)| about.is_file() || about.is_dir())
    }

    fn exists(&self, path: &str) -> bool {
        self.open(path).is_some() || self.real(path).is_some()
    }

    fn document(&self, path: &str) -> Option<Value> {
        if let Some(live) = self.open(path) {
            return serde_json::to_value(live.node().ok()?.to_json()).ok();
        }
        let (file, _) = self.real(path).filter(|(_, file)| file.is_file() && is_markdown(path))?;
        let text = fs::read(file).ok()?;
        let parsed = doc_markdown::parse(&String::from_utf8_lossy(&text)).ok()?;
        serde_json::to_value(parsed.doc).ok()
    }

    /// A file that can go into an export: none that is hidden, and none that is very large.
    fn file(&self, path: &str) -> Option<Vec<u8>> {
        let file = self.docs.workspace.servable(path).ok()??;
        let about = fs::metadata(&file).ok()?;
        if about.is_file() && about.len() <= MAX_FILE { fs::read(file).ok() } else { None }
    }

    /// The rows of a chart that are in a file, or `None` when that file cannot be in an export.
    fn rows(&self, document: &str, block: &Value) -> Option<Option<String>> {
        Some(match block["src"].as_str().unwrap_or_default() {
            "" => None,
            src => {
                // Only such a file, so that a chart cannot carry another one into the export.
                let path = linked(document, src)?;
                let is_csv = path.to_ascii_lowercase().ends_with(".csv");
                let csv = self.file(&path).filter(|_| is_csv)?;
                Some(String::from_utf8_lossy(&csv).into_owned())
            }
        })
    }

    /// The picture of a chart, or `None` for a table of its rows.
    fn chart(&self, document: &str, block: &Value) -> Option<String> {
        let csv = self.rows(document, block)?;
        let chart = self.diagrams.chart(block, csv.as_deref()).ok()?;
        Some(chart.svg).filter(|svg| chart.ok && !svg.is_empty())
    }

    /// Make the export of a document. `author` is the person whose copy it is, when git has a name.
    pub fn export(
        &self,
        path: &str,
        live: &Live,
        format: Format,
        view: View,
        engine: &Arc<Engine>,
        author: Option<&str>,
    ) -> anyhow::Result<Export> {
        let node = live.node()?;
        let mut args = json!({
            "doc": node.to_json(),
            "frontmatter": live.frontmatter(),
            "path": path,
            "threads": live.threads(),
            "suggestions": view,
            "author": author,
        });
        let slow = RefCell::new(HashSet::new());
        let answer = |name: &str, args: Value| {
            let text = args.as_str().unwrap_or_default();
            let bytes = |bytes: Option<Vec<u8>>| json!(bytes.map(|bytes| BASE64.encode(bytes)));
            match name {
                "file" => bytes(self.file(text)),
                "picture" => bytes(self.diagrams.png(text, "light", &engine.fonts).ok()),
                "chart" => json!(self.chart(path, &args)),
                "plainChart" => {
                    let rows = self.rows(path, &args);
                    let chart =
                        rows.and_then(|csv| self.diagrams.plain_chart(&args, csv.as_deref()).ok());
                    chart.unwrap_or_default()
                }
                "mermaid" => self.charts.picture(text).map_or(
                    Value::Null,
                    |drawing| json!({ "svg": drawing.svg, "alt": drawing.title }),
                ),
                "part" => part(engine, path, &args, &slow).map_or(
                    Value::Null,
                    |(view, _)| json!({ "svg": view.svg, "title": view.title }),
                ),
                "pixels" => part_as_pixels(engine, path, &args, &slow).unwrap_or_default(),
                _ => Value::Null,
            }
        };
        if format == Format::Html {
            let id = new_uuid();
            args["exportId"] = id.clone().into();
            if view == View::Tracked {
                args["suggestions"] = "show".into();
            }
            let page = self.call("html", args, answer)?;
            let page = page.as_str().context("The page is empty.")?;
            return Ok(Export { bytes: page.into(), id: Some(id) });
        }
        #[derive(Deserialize)]
        struct File {
            path: String,
            text: Option<String>,
            base64: Option<String>,
        }
        let files: Vec<File> = serde_json::from_value(self.call("word", args, answer)?)?;
        let mut parts = Vec::with_capacity(files.len());
        let texts = files.iter().filter_map(|file| Some((&*file.path, file.text.as_deref()?)));
        let texts: HashMap<&str, &str> = texts.collect();
        // So that its paragraphs and the rows of its charts are known when it comes back.
        let document = texts.get("word/document.xml").context("The document is empty.")?;
        let document = word::stamp(&word::stamp_charts(document, &texts), &node);
        for File { path, text, base64 } in files {
            let data = match text {
                Some(_) if path == "word/document.xml" => document.clone().into_bytes(),
                Some(text) => text.into_bytes(),
                None => BASE64.decode(base64.unwrap_or_default())?,
            };
            parts.push((path, data));
        }
        let bytes = zip(parts.iter().map(|(path, data)| (&**path, &**data)))?;
        Ok(Export { bytes, id: None })
    }

    /// Read the file of a review, and say what it changes. `applied` is what earlier ones did.
    pub fn review(
        &self,
        path: &str,
        live: &Live,
        text: &str,
        applied: &[String],
    ) -> anyhow::Result<Review> {
        let args = json!({
            "text": text,
            "threads": live.threads(),
            "path": path,
            "applied": applied,
            "doc": live.node()?.to_json(),
        });
        Ok(serde_json::from_value(self.call("review", args, |_, _| Value::Null)?)?)
    }
}

/// The width that a part of another file is drawn at in an export, in pixels: that of the page.
const PART: f64 = 736.0;

/// How long an export waits for one part, and then leaves out what else is of that canvas.
const PATIENCE: Duration = Duration::from_secs(15);

/// The part of another file that an embed shows, and how tall it is.
fn part(
    engine: &Arc<Engine>,
    document: &str,
    block: &Value,
    slow: &RefCell<HashSet<String>>,
) -> Option<(EmbedView, f64)> {
    let text = |name: &str| block[name].as_str().unwrap_or_default().to_string();
    let src = link_target(document, &text("src"))?.path;
    let view = Some(text("view")).filter(|view| !view.is_empty());
    let asked = EmbedRef { kind: text("kind"), src, view };
    let height = block["height"].as_f64().unwrap_or(360.0).clamp(80.0, 2000.0);
    let runtime = tokio::runtime::Handle::current();
    if slow.borrow().contains(&asked.kind) {
        return None;
    }
    let drawn = |height| {
        let view =
            async { tokio::time::timeout(PATIENCE, engine.embed(&asked, PART, height)).await };
        let view = runtime.block_on(view).ok();
        if view.is_none() {
            slow.borrow_mut().insert(asked.kind.clone());
        }
        view
    };
    let view = drawn(height)?;
    // A clip has the shape of its video in the page, not that of the frame.
    let shape = view.video.as_ref().filter(|video| video.width > 0);
    let shape = shape.map(|video| PART * f64::from(video.height) / f64::from(video.width));
    let (view, height) = match shape {
        Some(height) => (drawn(height)?, height),
        None => (view, height),
    };
    view.problem.is_none().then_some((view, height))
}

fn part_as_pixels(
    engine: &Arc<Engine>,
    document: &str,
    block: &Value,
    slow: &RefCell<HashSet<String>>,
) -> Option<Value> {
    let (view, height) = part(engine, document, block, slow)?;
    let png = svg_to_png(&view.svg, &engine.fonts, 2.0).ok()?;
    Some(json!({
        "png": BASE64.encode(png), "width": PART, "height": height, "title": view.title,
    }))
}

/// A random id in the usual form.
fn new_uuid() -> String {
    let mut bytes: [u8; 16] = rand::random();
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-")
}
