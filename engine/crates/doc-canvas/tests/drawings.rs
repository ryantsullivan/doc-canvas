//! Drawing, checking and exporting with the real scripts: `pnpm engine:scripts` makes them. This
//! program is also what runs them, so it has its own `main`.

use canvas_engine::{Content, Engine, EngineConfig, Module, ToolOutput};
use doc_canvas::{Assets, Canvas, run_if_child};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const BOX: &str = "import { Frame, Box } from '@doc-canvas/diagram/kit';
export const width = 720;
export default function Flow() {
  return (
    <Frame title=\"Sign-up flow\" height={120}>
      <Box id=\"a\" x={40} y={40} w={160} h={48} label=\"Sign up\" />
    </Frame>
  );
}
";

struct Session {
    root: PathBuf,
    engine: Arc<Engine>,
    canvas: Arc<Canvas>,
}

impl Session {
    fn start(text: &str) -> Self {
        let root = std::env::temp_dir().join(format!("doc-canvas-draw-{}", rand::random::<u32>()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.md"), text).unwrap();
        let assets = Assets::of_plugin(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."));
        let mut config = EngineConfig::from_env("doc-canvas", "0", "test", 0);
        config.root = root.clone();
        config.state_dir = root.join(".doc-canvas");
        let fonts = assets.fonts();
        let canvas = Arc::new(Canvas::new(root.clone(), assets));
        let engine = Engine::new(config, vec![canvas.clone()], fonts).unwrap();
        Self { root, engine, canvas }
    }

    async fn output(&self, name: &str, args: Value) -> Result<ToolOutput, String> {
        let answer = self.canvas.call(&self.engine, name, args).await;
        answer.map_err(|error| error.to_string())
    }

    /// The summary and the text that a tool answers with.
    async fn call(&self, name: &str, args: Value) -> (Value, String) {
        let answer = self.output(name, args).await.unwrap();
        let [Content::Text(summary), Content::Text(text)] = &*answer.content else { panic!() };
        (serde_json::from_str(summary).unwrap(), text.clone())
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.root.join(path)).unwrap()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

async fn a_diagram_is_drawn_seen_and_changed() {
    let session = Session::start("");
    let draw = json!({ "path": "a.md", "id": "flow", "module": BOX, "reason": "New" });
    let (drawn, text) = session.call("draw", draw.clone()).await;
    assert_eq!((&drawn["width"], &drawn["labels"]), (&json!(720), &json!(1)), "{drawn}");
    assert!(text.starts_with("Drew flow (720×120)."), "{text}");
    assert_eq!(session.read("a.canvas/diagrams/flow.jsx"), BOX);
    let svg = session.read("a.canvas/diagrams/flow.svg");
    assert!(svg.contains(">Sign up<") && !svg.contains("var("), "{svg}");

    let look = json!({ "path": "a.md", "blockId": drawn["blockId"] });
    let seen = session.output("look", look).await.unwrap();
    let [Content::Text(_), Content::Png(png)] = &*seen.content else { panic!("{seen:?}") };
    assert_eq!(&png[1..4], b"PNG");
    assert_eq!(png[16..20], 1440_u32.to_be_bytes());

    let (same, _) = session.call("draw", draw).await;
    assert_eq!(same["changed"], false);
    let edit = json!({
        "path": "a.md", "id": "flow", "find": "Sign up\"", "replace": "Join\"", "mode": "direct",
    });
    let (_, text) = session.call("edit_drawing", edit).await;
    assert!(text.starts_with("Redrew flow"), "{text}");
    assert_eq!(session.read("a.canvas/diagrams/flow.jsx"), BOX);
    let (_, text) = session.call("read_doc", json!({ "path": "a.md", "range": "all" })).await;
    assert!(text.contains("a.canvas/diagrams/flow."), "{text}");
}

async fn a_module_that_is_wrong_changes_nothing() {
    let session = Session::start("");
    for (module, why) in [
        ("export default 1;", "(validate)"),
        (
            &*BOX.replace(
                "export default function Flow() {",
                "export default function Flow() {\n  for (;;) {}",
            ),
            "",
        ),
        (&*BOX.replace("label=\"Sign up\"", "label={nothing.here}"), "nothing"),
    ] {
        let draw = json!({ "path": "a.md", "id": "flow", "module": module });
        let error = session.output("draw", draw).await.unwrap_err();
        assert!(error.starts_with("The diagram did not build") && error.contains(why), "{error}");
    }
    assert!(!session.root.join("a.canvas").exists());
}

async fn the_whole_page_is_seen() {
    let chart = ":::chart{type=bar x=Q y=Sales}\n```csv\nQ,Sales\nA,3\nB,1500.5\n```\n:::\n";
    let picture = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 40 20\"/>";
    let session = Session::start(&format!(
        "# Plan\n\n![Map](map.svg)\n\n![](https://a.example/b.png)\n\n{chart}\n| A | B |\n| - | - |\n\
         | 1 | *two* |\n\n> [!TIP]\n> Go.\n\n- [x] Done\n\n1. One[^1]\n\n[^1]: 注\n\n{}",
        "Many words in a row, again and again, until the page is full. ".repeat(40)
    ));
    fs::write(session.root.join("map.svg"), picture).unwrap();
    let seen = async |args: Value| session.output("look", args).await;
    let first = seen(json!({ "path": "a.md" })).await.unwrap();
    let [Content::Text(text), pictures @ ..] = &*first.content else { panic!("{first:?}") };
    assert!(text.starts_with(&format!("Pages 1 to {0} of {0}. ", pictures.len())), "{text}");
    assert!((2..=3).contains(&pictures.len()), "{text}");
    assert!(text.contains("Not drawn here, but on the page: 注"), "{text}");
    let shown = text.split("On page 1: ").nth(1).unwrap();
    let kinds: Vec<_> = shown.split(", ").map(|one| one.split(' ').next().unwrap()).collect();
    assert_eq!(kinds, ["picture", "picture", "chart"], "{text}");
    let sizes = pictures.iter().map(|picture| {
        let Content::Png(png) = picture else { panic!() };
        let number = |at: usize| u32::from_be_bytes(png[at..at + 4].try_into().unwrap());
        (number(16), number(20))
    });
    let sizes: Vec<_> = sizes.collect();
    assert_eq!(sizes[0], (846, 1191));
    assert!(sizes.last().unwrap().1 < 1191, "{sizes:?}");
    let second = seen(json!({ "path": "a.md", "page": 2, "theme": "dark" })).await.unwrap();
    assert_eq!(second.content.len(), pictures.len());
    let error = seen(json!({ "path": "a.md", "page": 9 })).await.unwrap_err();
    assert!(error.contains("no page 9"), "{error}");
}

async fn the_checks_find_what_is_wrong() {
    let text = "# Plan\n\nSee [the notes](notes.md#risks), [this](a.md#nothing) and ![](a.png).\n";
    let session = Session::start(text);
    fs::write(session.root.join("notes.md"), "# Notes\n\n## Risks\n").unwrap();
    let (summary, text) = session.call("check", json!({ "path": "a.md" })).await;
    assert_eq!(summary["ok"], false, "{text}");
    let rules = summary["findings"].as_array().unwrap().iter().map(|finding| &finding["rule"]);
    assert_eq!(rules.collect::<Vec<_>>(), ["broken-link", "broken-link", "missing-alt"], "{text}");
    assert!(text.contains("No heading in this document matches #nothing."), "{text}");
    assert!(text.contains("Blocker in b"), "{text}");
}

async fn a_document_is_exported() {
    let chart = ":::chart{type=bar x=Q y=Sales}\n```csv\nQ,Sales\nA,3\nB,1500.5\n```\n:::\n";
    let mermaid = "```mermaid\nflowchart LR\nA[Draft] --> B[Review]\n```\n";
    let session =
        Session::start(&format!("# Plan\n\nShip on *Friday*, $x^2$.\n\n{chart}\n{mermaid}"));
    let (page, text) = session.call("export", json!({ "path": "a.md", "format": "html" })).await;
    assert_eq!(page["file"], "a.canvas/exports/a.html", "{text}");
    let html = session.read("a.canvas/exports/a.html");
    assert!(html.contains("<em") && html.contains(page["exportId"].as_str().unwrap()));
    assert!(html.contains("katex"));
    assert!(html.contains("<figure class=\"dc-figure dc-mermaid\"><img src=\"data:image/svg+xml"));
    assert_eq!(session.read("a.canvas/exports/.gitignore"), "*\n");

    let (word, text) = session.call("export", json!({ "path": "a.md", "format": "docx" })).await;
    assert!(text.contains("Open comments are Word comments."), "{text}");
    let bytes = fs::read(session.root.join(word["file"].as_str().unwrap())).unwrap();
    assert!(bytes.starts_with(b"PK\x03\x04") && word["bytes"] == bytes.len());
}

async fn a_review_comes_back_once() {
    let session = Session::start("# Plan\n\nShip on Friday, after the review.\n");
    let review = json!({
        "format": "doc-canvas-review", "version": 1, "doc": "a.md", "exportId": "copy",
        "exportedAt": "2026-12-21T10:00:00.000Z", "reviewer": "Sam",
        "comments": [{
            "id": "c_00000000rev1", "threadId": "c_00000000rev1",
            "author": { "kind": "person", "name": "Sam" }, "body": "Which one?",
            "createdAt": "2026-12-21T11:00:00.000Z",
            "anchor": { "quote": "the review", "prefix": "after ", "suffix": "." }, "status": "open",
        }],
        "statusChanges": [],
    });
    fs::write(session.root.join("a.review.json"), review.to_string()).unwrap();
    let full = session.root.join("a.review.json");
    let import = json!({ "path": "a.md", "file": full });
    let (_, text) = session.call("import_review", import.clone()).await;
    assert_eq!(text, "Imported Sam's review of a.md: 1 new comment, 0 replies, 0 status changes.");
    let comment = session.read("a.canvas/comments/c_00000000rev1.json");
    assert!(comment.contains("Which one?") && comment.contains("the review"), "{comment}");
    let (_, text) = session.call("import_review", import).await;
    assert!(text.ends_with("Nothing new: this review was already imported."), "{text}");

    fs::write(session.root.join("b.json"), "{}").unwrap();
    let wrong = session.output("import_review", json!({ "path": "a.md", "file": "b.json" })).await;
    assert_eq!(wrong.unwrap_err(), "This is not a doc-canvas review file.");
}

fn main() {
    run_if_child();
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        a_diagram_is_drawn_seen_and_changed().await;
        println!("test drawn ... ok");
        a_module_that_is_wrong_changes_nothing().await;
        println!("test wrong ... ok");
        the_whole_page_is_seen().await;
        the_checks_find_what_is_wrong().await;
        println!("test checks ... ok");
        a_document_is_exported().await;
        println!("test exports ... ok");
        a_review_comes_back_once().await;
        println!("test review ... ok");
    });
}
