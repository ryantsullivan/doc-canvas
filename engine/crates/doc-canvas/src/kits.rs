//! The brand kits that the page can be shown with, and the one that was chosen for this repository.

use crate::workspace::read;
use canvas_engine::EngineConfig;
use canvas_engine::kits::{FoundKits, Kit, KitSearch, discover};
use doc_live::{json_text, write_file};
use serde_json::{Map, Value, json};
use std::path::PathBuf;

pub struct Kits {
    search: KitSearch,
    /// Has the choice, in the canvas's own folder.
    settings: PathBuf,
}

impl Kits {
    pub fn new(config: &EngineConfig, state_dir: PathBuf) -> Self {
        let mut search = KitSearch::from_env(config);
        // The canvas can know its plugin when Claude Code does not say.
        let plugin = std::env::var_os("DOC_CANVAS_PLUGIN_ROOT").map(PathBuf::from);
        search.plugin_root = plugin.or(search.plugin_root);
        Self { search, settings: state_dir.join("settings.json") }
    }

    fn settings(&self) -> Map<String, Value> {
        let text = read(&self.settings).ok().flatten().unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    }

    /// The kit of a repository that says so in its own settings, unless the person chose another.
    fn active(&self, found: &FoundKits) -> Option<String> {
        let chosen = self.settings().get("kit").map(|kit| kit.as_str().map(str::to_owned));
        let project = found.settings.kit.clone();
        let id = if found.settings.locked { project } else { chosen.unwrap_or(project) }?;
        found.kits.iter().any(|kit| kit.id == id).then_some(id)
    }

    /// What the page can choose from.
    pub fn state(&self) -> Value {
        let found = discover(&self.search);
        let kit = |kit: &Kit| {
            json!({
                "id": kit.id,
                "label": kit.label,
                "version": kit.version,
                "source": kit.source,
            })
        };
        let problems = found.problems.iter().map(|problem| {
            json!({ "source": problem.source, "name": problem.name, "errors": problem.errors })
        });
        json!({
            "kits": found.kits.iter().map(kit).collect::<Vec<_>>(),
            "active": self.active(&found),
            "problems": problems.collect::<Vec<_>>(),
        })
    }

    fn find(&self, id: &str) -> Option<Kit> {
        discover(&self.search).kits.into_iter().find(|kit| kit.id == id)
    }

    /// Choose a kit, or none. Gives whether it is there.
    pub fn choose(&self, id: Option<&str>) -> std::io::Result<bool> {
        if id.is_some_and(|id| self.find(id).is_none()) {
            return Ok(false);
        }
        let mut settings = self.settings();
        settings.insert("kit".into(), json!(id));
        write_file(&self.settings, json_text(&settings.into()))?;
        Ok(true)
    }

    /// The `kit.json` of a kit, with the version that it was found with.
    pub fn manifest(&self, id: &str) -> Option<String> {
        let kit = self.find(id)?;
        let text = read(&kit.dir.join("kit.json")).ok()??;
        let mut manifest: Value = serde_json::from_str(&text).ok()?;
        manifest["version"] = kit.version.into();
        Some(json_text(&manifest))
    }

    pub fn file(&self, id: &str, path: &str) -> Option<PathBuf> {
        self.find(id)?.file(path)
    }
}
