//! The diagrams of a document: for each, a module that draws it and the picture that it drew, in
//! `<name>.canvas/diagrams/`. The block's `src` names the picture. A redraw makes a new pair of files,
//! `<id>.<revision>`, so what the person sees today stays until they decide.

use crate::scripts::{Kept, Scripts};
use crate::workspace::{Workspace, entries, read};
use anyhow::anyhow;
use canvas_engine::Fonts;
use canvas_engine::render::svg_to_png;
use doc_live::{Live, origin, write_file};
use doc_scripts::Failure;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::task::block_in_place;

pub const FOLDER: &str = "diagrams";
/// Stands for the rows of a module where the id of a label is asked for.
pub const ROWS: &str = "$data";
const MAX_ID: usize = 48;
const MAX_MODULE: usize = 256 * 1024;
/// How many drawings are remembered.
const REMEMBERED: usize = 32;
/// For checking and compiling, which only depend on the length of the module.
const CHECK_LIMIT: Duration = Duration::from_secs(20);
const DRAW_LIMIT: Duration = Duration::from_secs(10);

/// What came of a module.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Drawing {
    pub ok: bool,
    /// Where it failed: `validate`, `compile`, `run` or `render`.
    pub stage: String,
    pub svg: String,
    pub width: Option<Number>,
    pub height: Option<Number>,
    pub labels: Vec<Label>,
    pub anchors: Vec<String>,
    pub issues: Vec<Issue>,
    /// What stands badly in a picture that draws.
    pub notes: Vec<String>,
    /// The words that it opens with.
    pub title: String,
    /// An id that they make.
    pub id: String,
    /// The rows that the module draws from, if any, and what the page has to know to change them.
    pub rows: Option<Value>,
    /// The picture for its file, in colours that show anywhere.
    file: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Label {
    pub id: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Issue {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

impl Drawing {
    fn failed(stage: &str, code: &str, message: impl Into<String>) -> Self {
        let issue = Issue { code: code.into(), message: message.into(), line: None };
        Self { stage: stage.into(), issues: vec![issue], ..Self::default() }
    }

    /// The issues for Claude, a line for each.
    pub fn problems(&self) -> String {
        let line = |issue: &Issue| match issue.line {
            Some(line) => format!("line {line}: {}", issue.message),
            None => issue.message.clone(),
        };
        self.issues.iter().take(12).map(line).collect::<Vec<_>>().join("\n")
    }

    /// The notes for Claude, or nothing.
    pub fn advice(&self) -> String {
        let mut advice = self.notes.iter().map(|note| format!("\n- {note}")).collect::<String>();
        if !advice.is_empty() {
            advice.insert_str(0, "\nFix these:");
        }
        advice
    }

    /// Whether another try can give something else.
    fn is_by_chance(&self) -> bool {
        !self.ok && !matches!(&*self.stage, "validate" | "compile")
    }
}

/// What compiling a module gives: code, or what is wrong with it.
#[derive(Deserialize)]
#[serde(untagged)]
enum Compiled {
    Code { code: String, width: Number, rows: Option<Value> },
    Failed { stage: String, issues: Vec<Issue> },
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Drawn {
    stage: String,
    issues: Vec<Issue>,
    svg: String,
}

/// Names the text of a module.
pub fn revision(source: &str) -> String {
    let hash = Sha256::digest(source);
    hash[..4].iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Whether a file here can have a name: the id of a diagram, and a revision for some.
fn is_file(name: &str) -> bool {
    let (id, revision) = match name.split_once('.') {
        Some((id, revision)) => (id, Some(revision)),
        None => (name, None),
    };
    let is_hex = |byte: u8| matches!(byte, b'0'..=b'9' | b'a'..=b'f');
    is_id(id) && revision.is_none_or(|text| text.len() == 8 && text.bytes().all(is_hex))
}

/// Whether a diagram can have an id: lower-case letters, digits and dashes.
pub fn is_id(id: &str) -> bool {
    let is_allowed = |byte: u8| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-');
    (1..=MAX_ID).contains(&id.len()) && !id.starts_with('-') && id.bytes().all(is_allowed)
}

/// The start of a `src` in a document, before the name of the file.
pub fn folder_in(workspace: &Workspace, document: &str) -> String {
    let folder = workspace.side_folder(document);
    let name = folder.file_name().unwrap_or_default().to_string_lossy();
    format!("{name}/{FOLDER}/")
}

pub fn source_of(workspace: &Workspace, document: &str, file: &str) -> String {
    format!("{}{file}.svg", folder_in(workspace, document))
}

/// The file that a `src` names. `None` when it is no diagram of the document, such as a picture from
/// elsewhere.
pub fn file_of<'a>(workspace: &Workspace, document: &str, source: &'a str) -> Option<&'a str> {
    let source = source.strip_prefix("./").unwrap_or(source);
    let file = source.strip_prefix(&*folder_in(workspace, document))?.strip_suffix(".svg")?;
    Some(file).filter(|file| is_file(file))
}

/// The module of a file.
pub fn module(workspace: &Workspace, document: &str, file: &str) -> anyhow::Result<Option<String>> {
    Ok(read(&place(workspace, document, file, "jsx")?)?)
}

/// Where a file is. The folder can be a link, which must not lead out of the repository.
fn place(
    workspace: &Workspace,
    document: &str,
    file: &str,
    ending: &str,
) -> anyhow::Result<PathBuf> {
    let place = workspace.side_folder(document).join(FOLDER).join(format!("{file}.{ending}"));
    Ok(workspace.resolve_real(&workspace.name(&place))?)
}

/// The ids that have any file in a folder.
pub fn ids_in(folder: &Path) -> HashSet<String> {
    let id = |name: String| name.split('.').next().unwrap_or_default().to_owned();
    entries(folder).into_iter().map(|(name, _)| id(name)).collect()
}

/// The file of a module that changed on disk. `None` for anything else.
pub fn module_at(workspace: &Workspace, document: &str, path: &Path) -> Option<String> {
    let folder = workspace.side_folder(document).join(FOLDER);
    let name = path.strip_prefix(folder).ok()?.to_str()?;
    name.strip_suffix(".jsx").filter(|file| is_file(file)).map(str::to_owned)
}

/// Why the words of a label did not change.
#[derive(Debug)]
pub enum NoLabel {
    /// There is no such label, or no module, in words.
    Missing(String),
    Failed(anyhow::Error),
}

pub struct Diagrams {
    workspace: Workspace,
    scripts: Arc<Scripts>,
    /// The last ones, by the text and the prefix of the ids. The newest is the last.
    known: Mutex<Vec<([u8; 32], Arc<Drawing>)>>,
    changing: Locks,
    /// The modules that were written here, so that they are not drawn again as changes from outside.
    written: Mutex<HashMap<PathBuf, String>>,
}

impl Diagrams {
    pub fn new(workspace: Workspace, scripts: Arc<Scripts>) -> Self {
        Self {
            workspace,
            scripts,
            known: Mutex::default(),
            changing: Locks::default(),
            written: Mutex::default(),
        }
    }

    /// Wait until no one else changes a diagram. A change reads the module, draws and writes, and the
    /// next one starts from its result.
    pub async fn change(&self, document: &str, id: &str) -> tokio::sync::OwnedMutexGuard<()> {
        self.changing.lock(format!("{document}#{id}")).await
    }

    /// Draw a module. With a prefix for the ids in the picture, several can be on one page. This
    /// takes a while.
    pub fn draw(&self, source: &str, prefix: Option<&str>) -> Arc<Drawing> {
        if source.len() > MAX_MODULE {
            let message = "The module is over 256 KB. Draw less in one diagram.";
            return Arc::new(Drawing::failed("validate", "size", message));
        }
        let key = Sha256::new().chain_update(prefix.unwrap_or_default()).chain_update([0]);
        let key: [u8; 32] = key.chain_update(source).finalize().into();
        let mut known = self.known.lock().unwrap();
        if let Some(at) = known.iter().position(|(other, _)| *other == key) {
            let found = known.remove(at);
            known.push(found.clone());
            return found.1;
        }
        drop(known);
        let drawing = Arc::new(self.draw_new(source, prefix));
        if !drawing.is_by_chance() {
            let mut known = self.known.lock().unwrap();
            known.push((key, drawing.clone()));
            if known.len() > REMEMBERED {
                known.remove(0);
            }
        }
        drawing
    }

    fn draw_new(&self, source: &str, prefix: Option<&str>) -> Drawing {
        let failed = |stage: &str, error: Failure| {
            Drawing::failed(stage, "render", format!("The diagram could not be drawn: {error}."))
        };
        let (code, width, rows) = match self.call("compile", json!(source)) {
            Ok(Compiled::Code { code, width, rows }) => (code, width, rows),
            Ok(Compiled::Failed { stage, issues }) => {
                return Drawing { stage, issues, ..Drawing::default() };
            }
            Err(error) => return failed("render", error),
        };
        let drawn = match self.scripts.draw(json!({ "code": code, "width": width }), DRAW_LIMIT) {
            // Whatever the module made of this, it is no more than text for `finish`.
            Ok(drawn) => serde_json::from_value(drawn).unwrap_or_default(),
            Err(Failure::TooLong(limit)) => {
                let message = format!(
                    "The diagram took longer than {} s to draw. Look for a loop that never ends.",
                    limit.as_secs()
                );
                return Drawing::failed("render", "timeout", message);
            }
            Err(Failure::Stopped(_)) => {
                let message = "The diagram stopped before it finished drawing.";
                return Drawing::failed("run", "run", message);
            }
            Err(error) => return failed("run", error),
        };
        let Drawn { stage, issues, svg } = drawn;
        if !issues.is_empty() {
            return Drawing { stage, issues, ..Drawing::default() };
        }
        if svg.is_empty() {
            return Drawing::failed("run", "run", "The diagram drew nothing.");
        }
        let args = json!({ "svg": svg, "width": width, "idPrefix": prefix });
        let mut drawing: Drawing = match self.call("finish", args) {
            Ok(drawing) => drawing,
            Err(error) => return failed("render", error),
        };
        drawing.rows = rows;
        drawing.stage = if drawing.ok { "done" } else { "render" }.into();
        drawing
    }

    fn call<T: for<'a> Deserialize<'a>>(&self, name: &str, args: Value) -> Result<T, Failure> {
        let nothing = |_: &str, _: Value| Value::Null;
        let result = self.scripts.call(Kept::Diagrams, name, args, CHECK_LIMIT, nothing)?;
        serde_json::from_value(result).map_err(|error| Failure::Stopped(error.to_string()))
    }

    /// Draw the chart of a block, from its own rows or from a file's.
    pub fn chart(&self, block: &Value, csv: Option<&str>) -> Result<Drawing, Failure> {
        self.call("chart", json!({ "block": block, "csv": csv }))
    }

    /// The numbers and colours of the chart of a block, for a program that draws it itself. Null for one
    /// that has more than such a program can draw.
    pub fn plain_chart(&self, block: &Value, csv: Option<&str>) -> Result<Value, Failure> {
        self.call("plainChart", json!({ "block": block, "csv": csv }))
    }

    /// A picture as pixels, in the colours of a theme.
    pub fn png(&self, svg: &str, theme: &str, fonts: &Fonts) -> anyhow::Result<Vec<u8>> {
        svg_to_png(&self.themed(svg, theme)?, fonts, 2.0)
    }

    /// A drawing in the colours of a theme.
    pub fn themed(&self, svg: &str, theme: &str) -> anyhow::Result<String> {
        Ok(self.call("themed", json!({ "svg": svg, "theme": theme }))?)
    }

    pub fn module(&self, document: &str, file: &str) -> anyhow::Result<Option<String>> {
        module(&self.workspace, document, file)
    }

    /// Write a module and what it drew, side by side.
    pub fn write(
        &self,
        document: &str,
        file: &str,
        source: &str,
        drawing: &Drawing,
    ) -> anyhow::Result<()> {
        if !is_file(file) {
            return Err(anyhow!("Not a diagram file name: {file}"));
        }
        let place = |ending| place(&self.workspace, document, file, ending);
        let module = place("jsx")?;
        self.written.lock().unwrap().insert(module.clone(), source.into());
        write_file(&module, source)?;
        Ok(write_file(&place("svg")?, &drawing.file)?)
    }

    pub fn folder(&self, document: &str) -> PathBuf {
        self.workspace.side_folder(document).join(FOLDER)
    }

    /// The person changed the words of a label in the page, or the rows, which have the label
    /// `ROWS`: change only those in the module, and draw it again. With `before`, rows that are no longer
    /// these stay as they are. Nothing is written when it cannot be drawn. Gives the module as it is then.
    pub async fn set_label(
        &self,
        document: &str,
        file: &str,
        label: &str,
        text: &str,
        before: Option<&str>,
    ) -> Result<(String, Arc<Drawing>), NoLabel> {
        let id = file.split('.').next().unwrap_or(file);
        let _changing = self.change(document, id).await;
        let source = self.module(document, file).map_err(NoLabel::Failed)?;
        let Some(source) = source else {
            return Err(NoLabel::Missing("That diagram has no module.".into()));
        };
        block_in_place(|| {
            let args = json!({ "source": source, "label": label, "text": text, "before": before });
            let changed: String = match self.call("setLabel", args) {
                Ok(changed) => changed,
                Err(Failure::Threw(error)) if error.code.is_some() => {
                    return Err(NoLabel::Missing(error.message));
                }
                Err(error) => return Err(NoLabel::Failed(error.into())),
            };
            let drawing = self.draw(&changed, None);
            if !drawing.ok {
                return Ok((source, drawing));
            }
            self.write(document, file, &changed, &drawing).map_err(NoLabel::Failed)?;
            Ok((changed, drawing))
        })
    }

    /// A module changed on disk, in an editor or by git: bring its picture up to date. `None` when the
    /// change was made here.
    pub async fn follow(
        &self,
        document: &str,
        file: &str,
    ) -> anyhow::Result<Option<(String, Arc<Drawing>)>> {
        let id = file.split('.').next().unwrap_or(file);
        let _changing = self.change(document, id).await;
        let Some(source) = self.module(document, file)? else { return Ok(None) };
        let module = place(&self.workspace, document, file, "jsx")?;
        let old = self.written.lock().unwrap().insert(module, source.clone());
        if old.as_ref() == Some(&source) {
            return Ok(None);
        }
        let drawing = block_in_place(|| self.draw(&source, None));
        if drawing.ok {
            write_file(&place(&self.workspace, document, file, "svg")?, &drawing.file)?;
        }
        Ok(Some((source, drawing)))
    }
}

/// Tell the pages that a file has a new drawing, so that they get it.
pub fn show(live: &Live, file: &str, source: &str, drawing: &Drawing) {
    let mut state = json!({ "rev": revision(source), "ok": drawing.ok });
    if !drawing.ok && !drawing.issues.is_empty() {
        state["issues"] = json!(drawing.issues);
    }
    let mut all: Map<String, Value> =
        live.meta("diagrams").as_object().cloned().unwrap_or_default();
    if all.get(file).is_some_and(|old| old["rev"] == state["rev"] && old["ok"] == state["ok"]) {
        return;
    }
    all.insert(file.into(), state);
    live.set_meta("diagrams", &all.into(), origin::CLAUDE_META);
}

/// A lock for each name.
#[derive(Default)]
pub struct Locks(Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>);

impl Locks {
    pub async fn lock(&self, name: String) -> tokio::sync::OwnedMutexGuard<()> {
        let lock = {
            let mut locks = self.0.lock().unwrap();
            locks.retain(|_, lock| lock.strong_count() > 0);
            let known = locks.get(&name).and_then(Weak::upgrade);
            known.unwrap_or_else(|| {
                let lock = Arc::default();
                locks.insert(name, Arc::downgrade(&lock));
                lock
            })
        };
        lock.lock_owned().await
    }
}

#[cfg(test)]
mod tests {
    use super::{is_file, revision};

    #[test]
    fn only_names_of_diagrams_are_files_here() {
        for name in ["flow", "a-1", "0", "flow.0a1b2c3d"] {
            assert!(is_file(name), "{name}");
        }
        for name in ["", "-a", "Flow", "../x", "a/b", "flow.0a1b2c3", "flow.0A1B2C3D", "a.b.c"] {
            assert!(!is_file(name), "{name}");
        }
        assert!(!is_file(&"a".repeat(49)));
        assert!(is_file(&format!("flow.{}", revision("x"))));
    }
}
