//! The document canvas on the shared engine: Markdown files that people and Claude write together.
//! `docs/ENGINE.md` says what else it is made of.

mod charts;
mod claims;
mod cover;
mod diagrams;
mod docs;
mod exports;
mod facts;
mod files;
mod frame;
mod headings;
mod hints;
mod history;
mod home;
mod kits;
mod link;
mod page;
mod pages;
mod parts;
mod presence;
mod scripts;
mod style;
mod tools;
mod word;
mod words;
mod workspace;
pub mod writers;
mod zip;

pub use doc_scripts::run_if_child;
pub use docs::Docs;
pub use workspace::Workspace;

use charts::Charts;
use diagrams::{Diagrams, Locks, show};
use docs::Changed;
use exports::Exports;
use facts::Facts;
use frame::Frame;
use kits::Kits;
use link::Link;
use page::Site;
use scripts::Scripts;
use style::Style;
use writers::Writers;

use canvas_engine::axum::Router;
use canvas_engine::embed::{EmbedOption, EmbedRequest, EmbedView};
use canvas_engine::{
    Engine, Files, Fonts, Hints, Module, Persist, ToolError, ToolOutput, ToolSpec, async_trait,
};
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc::UnboundedReceiver;

/// The kind of its documents, for the engine.
pub const KIND: &str = "doc";

/// The names, descriptions and arguments of the tools. After a change, a test writes what the evals have of
/// them: `pnpm vitest run scripts/test/eval-tools.test.ts --update`.
const TOOLS: &str = include_str!("../tools.json");

/// How often to look for scripts that nobody needs any more.
const REST: Duration = Duration::from_secs(30);

/// The document canvas, as a module of the engine.
pub struct Canvas {
    docs: Arc<Docs>,
    link: Arc<Link>,
    scripts: Arc<Scripts>,
    diagrams: Arc<Diagrams>,
    charts: Arc<Charts>,
    exports: Arc<Exports>,
    facts: Arc<Facts>,
    style: Arc<Style>,
    frame: Arc<Frame>,
    /// The subagents that write in a document.
    writers: Arc<Writers>,
    /// Taken when the engine starts.
    changed: Mutex<Option<UnboundedReceiver<Changed>>>,
    /// For the documents that a review goes into.
    importing: Locks,
    tools: Vec<ToolSpec>,
}

/// What comes with the plugin.
#[derive(Clone, Debug, Default)]
pub struct Assets {
    /// The folder of the templates.
    pub templates: Option<PathBuf>,
    /// The folder of the scripts for diagrams, checks and exports.
    pub scripts: Option<PathBuf>,
}

impl Assets {
    /// Where they are in the folder of the plugin.
    pub fn of_plugin(plugin: &Path) -> Self {
        Self {
            templates: Some(plugin.join("templates")),
            scripts: Some(plugin.join("dist/engine")),
        }
    }

    /// The fonts for pictures.
    pub fn fonts(&self) -> Fonts {
        let mut fonts = Fonts::new();
        if let Some(scripts) = &self.scripts {
            fonts.load_dir(&scripts.join("fonts"));
            fonts.set_fallback("Inter");
        }
        fonts
    }
}

impl Canvas {
    /// The canvas for the documents in a folder.
    pub fn new(root: PathBuf, assets: Assets) -> Self {
        let tools: Vec<Value> = serde_json::from_str(TOOLS).unwrap_or_default();
        let (docs, changed) = Docs::new(Workspace::new(root), assets.templates);
        let docs = Arc::new(docs);
        let frame = Arc::new(Frame::new(docs.clone(), "DOC_CANVAS"));
        let link = Arc::new(Link::new(docs.clone(), frame.clone()));
        let scripts = Arc::new(Scripts::new(assets.scripts));
        let diagrams = Arc::new(Diagrams::new(docs.workspace.clone(), scripts.clone()));
        let charts = Arc::new(Charts::new(diagrams.clone(), scripts.clone()));
        let facts = Arc::new(Facts::new(docs.clone()));
        let exports = Arc::new(Exports::new(
            docs.clone(),
            diagrams.clone(),
            charts.clone(),
            scripts.clone(),
            facts.clone(),
        ));
        let style = Arc::new(Style::new(docs.clone()));
        let writers = Arc::new(Writers::new(&docs.workspace.state_dir()));
        Self {
            docs,
            writers,
            link,
            scripts,
            diagrams,
            charts,
            exports,
            facts,
            style,
            frame,
            changed: Mutex::new(Some(changed)),
            importing: Locks::default(),
            tools: tools.iter().map(spec).collect(),
        }
    }

    /// Bring what the hooks and the pages know of Claude up to date now, not a moment later.
    pub fn refresh(&self, engine: &Arc<Engine>) {
        self.link.refresh(engine);
    }
}

#[async_trait]
impl Module for Canvas {
    fn kind(&self) -> &'static str {
        KIND
    }

    fn owns(&self, path: &str) -> bool {
        self.docs.workspace.document(path).is_ok()
    }

    fn persist(&self) -> Arc<dyn Persist> {
        self.docs.clone()
    }

    fn files(&self) -> Option<&dyn Files> {
        Some(self)
    }

    fn tools(&self) -> Vec<ToolSpec> {
        self.tools.clone()
    }

    fn frame_origins(&self) -> Vec<String> {
        self.frame.origins()
    }

    fn routes(&self, engine: Arc<Engine>) -> Router {
        page::routes(Site {
            docs: self.docs.clone(),
            diagrams: self.diagrams.clone(),
            charts: self.charts.clone(),
            exports: self.exports.clone(),
            facts: self.facts.clone(),
            style: self.style.clone(),
            frame: self.frame.clone(),
            kits: Kits::new(&engine.config, self.docs.workspace.state_dir()),
            resolving: Mutex::default(),
            engine,
        })
    }

    async fn embed(
        &self,
        engine: &Arc<Engine>,
        request: &EmbedRequest,
    ) -> Result<EmbedView, ToolError> {
        self.embedded(engine, request).await
    }

    async fn embed_views(
        &self,
        _engine: &Arc<Engine>,
        src: &str,
    ) -> Result<Vec<EmbedOption>, ToolError> {
        self.sections(src)
    }

    async fn start(&self, engine: &Arc<Engine>) {
        if let Err(error) = self.frame.start(engine).await {
            let _ = writeln!(std::io::stderr(), "[doc-canvas] no port for frames: {error}");
        }
        self.link.start(engine);
        if let Some(changed) = self.changed.lock().unwrap().take() {
            tokio::spawn(follow(changed, self.docs.clone(), self.diagrams.clone()));
        }
        let (facts, style) = (Arc::downgrade(&self.facts), Arc::downgrade(&self.style));
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(facts::LOOK).await;
                let (Some(facts), Some(style)) = (facts.upgrade(), style.upgrade()) else { break };
                let look = move || {
                    facts.look();
                    style.show();
                };
                let _ = tokio::task::spawn_blocking(look).await;
            }
        });
        self.writers.clear();
        let writers = Arc::downgrade(&self.writers);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(writers::LOOK).await;
                let Some(writers) = writers.upgrade() else { break };
                writers.look();
            }
        });
        let scripts = Arc::downgrade(&self.scripts);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(REST).await;
                let Some(scripts) = scripts.upgrade() else { break };
                scripts.rest();
            }
        });
    }

    async fn stop(&self, _engine: &Arc<Engine>) {
        self.link.stop();
    }

    async fn call(
        &self,
        engine: &Arc<Engine>,
        name: &str,
        args: Value,
    ) -> Result<ToolOutput, ToolError> {
        tools::Call::new(self, engine).run(name, args).await
    }
}

/// Draw the diagrams again whose modules changed on disk.
async fn follow(mut changed: UnboundedReceiver<Changed>, docs: Arc<Docs>, diagrams: Arc<Diagrams>) {
    while let Some((document, file)) = changed.recv().await {
        if let Ok(Some((source, drawing))) = diagrams.follow(&document, &file).await
            && let Some(live) = docs.get(&document)
        {
            live.end_draft();
            show(&live, &file, &source, &drawing);
        }
    }
}

fn text<'a>(tool: &'a Value, name: &str) -> &'a str {
    tool[name].as_str().unwrap_or_default()
}

fn spec(tool: &Value) -> ToolSpec {
    let hint = |name: &str| tool["annotations"][name].as_bool();
    let hints = Hints {
        destructive: hint("destructiveHint"),
        idempotent: hint("idempotentHint"),
        open_world: hint("openWorldHint"),
    };
    let schema = tool["inputSchema"].clone();
    let spec = ToolSpec::new(text(tool, "name"), text(tool, "description"), schema)
        .titled(text(tool, "title"))
        .with_hints(hints);
    if hint("readOnlyHint") == Some(true) { spec.read_only() } else { spec }
}
