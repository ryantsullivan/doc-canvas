//! `doc-canvas`: the document canvas as Claude Code starts it.

use canvas_engine::asks::with_prompt;
use canvas_engine::process::Process;
use canvas_engine::{Engine, EngineConfig};
use doc_canvas::{Assets, Canvas, Workspace, run_if_child, writers};
use serde_json::{Value, json};
use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;

const PORT: u16 = 4417;
/// The most hook input read. A Write carries the whole file it wrote.
const MAX_INPUT: u64 = 32 * 1024 * 1024;

fn main() -> anyhow::Result<()> {
    // Before any thread starts.
    run_if_child();
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() == Some("hook") {
        std::process::exit(hook(&args.next().unwrap_or_default()));
    }
    serve()
}

/// The hooks for what is asked on the page of all files, which wake Claude for it or tell of it with the
/// person's prompt, and those that tell several Claudes apart. The plugin's other hooks are scripts, in `hooks/`.
fn hook(event: &str) -> i32 {
    let mut text = String::new();
    let _ = std::io::stdin().take(MAX_INPUT).read_to_string(&mut text);
    let input: Value = serde_json::from_str(&text).unwrap_or_default();
    let root = EngineConfig::from_env("doc-canvas", "", "", PORT).root;
    match event {
        "listen" => {
            // Code 2 wakes Claude with what is on stderr.
            return canvas_talk::listen_home(&input, &root).map_or(0, |text| {
                eprintln!("{text}");
                2
            });
        }
        "prompt-submit" => {
            let asked = Process::of_hook().and_then(|claude| with_prompt(&root, &claude));
            if let Some(text) = asked {
                let said =
                    json!({ "hookEventName": "UserPromptSubmit", "additionalContext": text });
                println!("{}", json!({ "hookSpecificOutput": said }));
            }
        }
        "writer" => {
            if let Some(answer) = writers::mark(&input) {
                println!("{answer}");
            }
        }
        "writer-end" => writers::end(&input, &Workspace::new(root).state_dir()),
        _ => {}
    }
    0
}

#[tokio::main]
async fn serve() -> anyhow::Result<()> {
    let version = env!("CARGO_PKG_VERSION");
    let build = option_env!("DOC_CANVAS_BUILD").unwrap_or("dev");
    let mut config = EngineConfig::from_env("doc-canvas", version, build, PORT);
    config.instructions = include_str!("../instructions.txt").trim_end().into();
    let plugin = std::env::var_os("DOC_CANVAS_PLUGIN_ROOT").map(PathBuf::from);
    if config.web_dir.is_none() {
        config.web_dir = plugin.as_ref().map(|dir| dir.join("dist/web"));
    }
    let assets = plugin.as_deref().map(Assets::of_plugin).unwrap_or_default();
    let fonts = assets.fonts();
    let canvas = Canvas::new(config.root.clone(), assets);
    canvas_engine::run(Engine::new(config, vec![Arc::new(canvas)], fonts)?).await
}
