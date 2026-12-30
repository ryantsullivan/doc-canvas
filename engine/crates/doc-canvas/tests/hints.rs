//! Every template of the plugin is still unwritten after it was put in, so that a draft fills it in directly.

use canvas_engine::{Content, Engine, EngineConfig, Module};
use doc_canvas::{Assets, Canvas};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use std::{env, fs};

#[tokio::test(flavor = "multi_thread")]
async fn a_draft_goes_into_every_template_directly() {
    let root = env::temp_dir().join(format!("doc-canvas-hints-{}", rand::random::<u32>()));
    fs::create_dir_all(&root).unwrap();
    let plugin = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let mut config = EngineConfig::from_env("doc-canvas", "0", "test", 0);
    config.root = root.clone();
    config.state_dir = root.join(".doc-canvas");
    let assets = Assets::of_plugin(&plugin);
    let fonts = assets.fonts();
    let canvas = Arc::new(Canvas::new(root.clone(), assets));
    let engine = Engine::new(config, vec![canvas.clone()], fonts).unwrap();
    let mut tried = 0;
    for file in fs::read_dir(plugin.join("templates")).unwrap() {
        let file = file.unwrap().path();
        let name = file.file_stem().unwrap().to_str().unwrap();
        let path = format!("a-{name}.md");
        let open = json!({ "path": path, "template": name });
        canvas.call(&engine, "open_doc", open).await.unwrap();
        let text = fs::read_to_string(root.join(&path)).unwrap();
        let headings = text.lines().filter_map(|line| line.strip_prefix("## "));
        for heading in headings {
            let args = json!({ "path": path, "heading": heading, "markdown": "Written." });
            let answer = canvas.call(&engine, "write_section", args).await.unwrap();
            let Content::Text(summary) = &answer.content[0] else { panic!() };
            let summary: Value = serde_json::from_str(summary).unwrap();
            assert_eq!(summary["mode"], "direct", "{name}, {heading}: {summary}");
        }
        tried += 1;
    }
    assert!(tried >= 7);
    let _ = fs::remove_dir_all(root);
}
