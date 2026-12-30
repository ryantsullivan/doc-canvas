//! Mermaid charts in a document: how the page previews them, and how one becomes a diagram.

use crate::diagrams::{Diagrams, Drawing, Issue, ids_in, revision};
use crate::scripts::{Kept, Scripts};
use doc_scripts::Failure;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use tokio::task::block_in_place;

pub const MAX_CHART: usize = 64 * 1024;
const LIMIT: Duration = Duration::from_secs(10);
/// How many converted charts are remembered.
const REMEMBERED: usize = 64;
/// How long the page can take to put a new diagram into the document. Claude cannot take its id until
/// then.
const RESERVED: Duration = Duration::from_secs(120);

/// A chart as the module of a diagram, or what is wrong with it.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct Converted {
    ok: bool,
    source: String,
    warnings: Vec<String>,
    issues: Vec<Issue>,
}

impl Converted {
    fn failed(code: &str, message: impl Into<String>) -> Self {
        let issue = Issue { code: code.into(), message: message.into(), line: None };
        Self { issues: vec![issue], ..Self::default() }
    }
}

/// What the page shows for a chart.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Preview {
    pub ok: bool,
    pub svg: String,
    pub issues: Vec<Issue>,
    /// What of the chart the drawing leaves out.
    pub warnings: Vec<String>,
}

/// A diagram that a chart became.
#[derive(Clone, Debug)]
pub struct Made {
    pub id: String,
    pub alt: String,
}

pub struct Charts {
    diagrams: Arc<Diagrams>,
    scripts: Arc<Scripts>,
    /// The last ones, by their text. The newest is the last.
    known: Mutex<Vec<([u8; 32], Arc<Converted>)>>,
    /// A preview at a time, so that someone who types a large chart holds up nothing else.
    turn: tokio::sync::Mutex<()>,
    /// The preview that waits for its turn, for each block. Dropping it tells that a newer one is there.
    waiting: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// By the document and the id.
    reserved: Mutex<HashMap<(String, String), Instant>>,
}

impl Charts {
    pub fn new(diagrams: Arc<Diagrams>, scripts: Arc<Scripts>) -> Self {
        Self {
            diagrams,
            scripts,
            known: Mutex::default(),
            turn: tokio::sync::Mutex::default(),
            waiting: Mutex::default(),
            reserved: Mutex::default(),
        }
    }

    fn remembered(&self, key: &[u8; 32]) -> Option<Arc<Converted>> {
        let mut known = self.known.lock().unwrap();
        let at = known.iter().position(|(other, _)| other == key)?;
        let found = known.remove(at);
        known.push(found.clone());
        Some(found.1)
    }

    /// Turn a chart into the module of a diagram. The layout of a large one takes seconds.
    fn convert(&self, text: &str) -> Arc<Converted> {
        let key: [u8; 32] = Sha256::digest(text).into();
        if let Some(converted) = self.remembered(&key) {
            return converted;
        }
        if text.len() > MAX_CHART {
            return Arc::new(Converted::failed("size", "The chart is over 64 KB."));
        }
        let result =
            self.scripts
                .call(Kept::Charts, "convertMermaid", json!(text), LIMIT, |_, _| json!(null));
        let converted = match result {
            Ok(converted) => serde_json::from_value(converted).unwrap_or_else(|_| {
                Converted::failed("mermaid", "The chart could not be converted.")
            }),
            Err(Failure::TooLong(limit)) => {
                let message = format!(
                    "The chart took longer than {} s to lay out. Split it into smaller charts.",
                    limit.as_secs()
                );
                Converted::failed("timeout", message)
            }
            Err(error) => {
                // Another try can go better, so this is not remembered.
                let message = format!("The chart could not be converted: {error}.");
                return Arc::new(Converted::failed("mermaid", message));
            }
        };
        let converted = Arc::new(converted);
        let mut known = self.known.lock().unwrap();
        known.push((key, converted.clone()));
        if known.len() > REMEMBERED {
            known.remove(0);
        }
        converted
    }

    /// Wait for the turn of a preview. `None` when a newer text of the same block came meanwhile: only
    /// the last one is drawn.
    async fn turn(&self, block: Option<&str>) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        let Some(block) = block else { return Some(self.turn.lock().await) };
        let (sender, newer) = oneshot::channel();
        self.waiting.lock().unwrap().insert(block.into(), sender);
        tokio::select! {
            biased;
            _ = newer => None,
            turn = self.turn.lock() => {
                self.waiting.lock().unwrap().remove(block);
                Some(turn)
            }
        }
    }

    /// Draw a chart for the page. The ids in the picture are of its text, so that it can be on a page
    /// with others.
    pub async fn preview(&self, text: &str, block: Option<&str>) -> Preview {
        let is_known = self.remembered(&Sha256::digest(text).into()).is_some();
        let converted = if is_known || text.len() > MAX_CHART {
            self.convert(text)
        } else {
            let Some(_turn) = self.turn(block).await else {
                let message = "A newer version of this chart is being drawn.";
                let stale = Converted::failed("stale", message);
                return Preview { issues: stale.issues, ..Preview::default() };
            };
            block_in_place(|| self.convert(text))
        };
        let prefix = format!("dc-m-{}-", revision(text));
        block_in_place(|| self.draw(&converted, Some(&prefix))).0
    }

    /// A chart as a picture for an export. `None` when it cannot be drawn.
    pub fn picture(&self, text: &str) -> Option<Arc<Drawing>> {
        let prefix = format!("dc-m-{}-", revision(text));
        let (preview, drawing) = self.draw(&self.convert(text), Some(&prefix));
        preview.ok.then_some(drawing)
    }

    fn draw(&self, converted: &Converted, prefix: Option<&str>) -> (Preview, Arc<Drawing>) {
        if !converted.ok {
            let preview = Preview { issues: converted.issues.clone(), ..Preview::default() };
            return (preview, Arc::default());
        }
        let drawing = self.diagrams.draw(&converted.source, prefix);
        let preview = Preview {
            ok: drawing.ok,
            svg: if drawing.ok { drawing.svg.clone() } else { String::new() },
            issues: drawing.issues.clone(),
            warnings: converted.warnings.clone(),
        };
        (preview, drawing)
    }

    /// Whether a new diagram has an id that the document does not show yet.
    pub fn is_reserved(&self, document: &str, id: &str) -> bool {
        let mut reserved = self.reserved.lock().unwrap();
        reserved.retain(|_, since| since.elapsed() < RESERVED);
        reserved.contains_key(&(document.to_owned(), id.to_owned()))
    }

    /// Write the files of a diagram for a chart. Its id comes from the first words, and is that of no
    /// block (`taken`), no file, and no other chart that became a diagram a moment ago.
    pub async fn make(
        &self,
        document: &str,
        text: &str,
        taken: &HashSet<String>,
    ) -> anyhow::Result<Result<Made, Preview>> {
        // One at a time in a document, so that no two take the same id. No diagram has this one.
        let _making = self.diagrams.change(document, ":mermaid").await;
        let converted = block_in_place(|| self.convert(text));
        let (preview, drawing) = block_in_place(|| self.draw(&converted, None));
        if !preview.ok {
            return Ok(Err(Preview { svg: String::new(), ..preview }));
        }
        let (base, alt) = (&drawing.id, drawing.title.clone());
        let mut number = 1;
        loop {
            let id = if number == 1 { base.clone() } else { format!("{base}-{number}") };
            number += 1;
            // Claude can be drawing one with this id now.
            let _drawing = self.diagrams.change(document, &id).await;
            let on_disk = ids_in(&self.diagrams.folder(document));
            if taken.contains(&id) || on_disk.contains(&id) || self.is_reserved(document, &id) {
                continue;
            }
            let key = (document.to_owned(), id.clone());
            self.reserved.lock().unwrap().insert(key, Instant::now());
            self.diagrams.write(document, &id, &converted.source, &drawing)?;
            return Ok(Ok(Made { id, alt }));
        }
    }
}
