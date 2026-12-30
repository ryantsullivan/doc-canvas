//! What the page asks for over HTTP. `packages/engine-tests` asks from outside, over the
//! network; here is what needs a closer look.

use canvas_engine::axum::Router;
use canvas_engine::axum::body::{Body, to_bytes};
use canvas_engine::axum::http::{Request, StatusCode};
use canvas_engine::embed::{EmbedRef, EmbedView};
use canvas_engine::{Engine, EngineConfig, Files, Fonts, Module};
use doc_canvas::{Assets, Canvas};
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use tower::ServiceExt;

struct Page {
    root: PathBuf,
    router: Router,
    engine: Arc<Engine>,
    canvas: Arc<Canvas>,
}

impl Page {
    async fn open() -> Self {
        static NUMBER: AtomicUsize = AtomicUsize::new(0);
        let number = NUMBER.fetch_add(1, Ordering::Relaxed);
        let name = format!("doc-canvas-page-{}-{number}", std::process::id());
        let root = std::env::temp_dir().join(name);
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::write(root.join("docs/a.md"), "# Plan\n\nApprovals take four days.\n").unwrap();
        fs::write(root.join("secret.txt"), "beside the documents").unwrap();
        let mut config = EngineConfig::from_env("doc-canvas", "0", "test", 0);
        config.root = root.clone();
        config.state_dir = root.join(".doc-canvas");
        let canvas = Arc::new(Canvas::new(root.clone(), Assets::default()));
        let engine = Engine::new(config, vec![canvas.clone()], Fonts::new()).unwrap();
        canvas.start(&engine).await;
        Self { root, router: canvas.routes(engine.clone()), canvas, engine }
    }

    async fn send(&self, method: &str, address: &str, body: Vec<u8>) -> (StatusCode, Value) {
        let request = Request::builder().method(method).uri(address).body(Body::from(body));
        let response = self.router.clone().oneshot(request.unwrap()).await.unwrap();
        let status = response.status();
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
    }

    async fn get(&self, address: &str) -> (StatusCode, Value) {
        self.send("GET", address, Vec::new()).await
    }

    async fn post(&self, address: &str, body: Value) -> (StatusCode, Value) {
        self.send("POST", address, body.to_string().into_bytes()).await
    }

    fn file(&self, path: &str) -> String {
        fs::read_to_string(self.root.join(path)).unwrap()
    }

    fn git(&self, arguments: &[&str]) {
        let own = ["-c", "user.name=Dana", "-c", "user.email=dana@mail.example"];
        let done = Command::new("git").current_dir(&self.root).args(own).args(arguments).output();
        assert!(done.unwrap().status.success());
    }
}

impl Drop for Page {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_document_has_the_title_as_it_was_typed() {
    let page = Page::open().await;
    let asked =
        json!({ "path": "docs/new.md", "title": " *Big*  <b>plans</b> ", "exclusive": true });
    let (status, answer) = page.post("/docs", asked.clone()).await;
    assert_eq!((status, answer), (StatusCode::OK, json!({ "path": "docs/new.md" })));
    assert_eq!(page.file("docs/new.md"), "# \\*Big\\* \\<b>plans\\</b>\n");
    let (status, answer) = page.post("/docs", asked).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(answer["error"], "There is already a document at docs/new.md.");
}

#[cfg(unix)]
fn link(to: &Path, at: &Path) {
    std::os::unix::fs::symlink(to, at).unwrap();
}

/// A junction, since only an administrator can make a symbolic link there.
#[cfg(windows)]
fn link(to: &Path, at: &Path) {
    let path = |path: &Path| path.to_string_lossy().replace('/', "\\");
    let made = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J", &path(at), &path(to)])
        .output()
        .unwrap();
    assert!(made.status.success(), "{made:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_that_is_not_utf8_is_not_opened() {
    let page = Page::open().await;
    let file = page.root.join("docs/old.md");
    fs::write(&file, b"# Caf\xe9\n").unwrap();
    let (_, answer) = page.get("/exists?doc=docs/old.md").await;
    assert_eq!(answer["exists"], true);
    assert!(answer["problem"].as_str().unwrap().contains("UTF-8"), "{answer}");
    let (status, _) = page.post("/docs", json!({ "path": "docs/old.md" })).await;
    assert!(!status.is_success());
    assert_eq!(fs::read(&file).unwrap(), b"# Caf\xe9\n");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_page_of_all_files_leaves_one_that_is_not_utf8_as_it_is() {
    let page = Page::open().await;
    let file = page.root.join("docs/old.md");
    fs::write(&file, b"# Caf\xe9\n").unwrap();
    let about = page.canvas.about(&page.engine, "docs/old.md").unwrap();
    assert!(about.problem.is_some() && about.title.is_empty(), "{:?}", about.title);
    assert!(page.canvas.rename(&page.engine, "docs/old.md", "New").await.is_err());
    assert!(page.canvas.copy(&page.engine, "docs/old.md", "Copy").await.is_err());
    assert_eq!(fs::read(&file).unwrap(), b"# Caf\xe9\n");
    assert_eq!(
        fs::read_dir(page.root.join("docs"))
            .unwrap()
            .filter(|f| { f.as_ref().unwrap().path().extension().is_some_and(|e| e == "md") })
            .count(),
        2
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_outside_the_repository_is_served() {
    let page = Page::open().await;
    let outside = page.root.with_extension("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("b.md"), "# Not here\n").unwrap();
    link(&outside, &page.root.join("docs/link"));
    for path in ["../x.md", "docs/link/b.md", "%2Fetc%2Fpasswd"] {
        let (status, _) = page.get(&format!("/files/{path}")).await;
        assert!(status.is_client_error(), "{path}: {status}");
        let (_, answer) = page.get(&format!("/exists?doc={path}")).await;
        assert_eq!(answer, json!({ "exists": false }), "{path}");
        let (status, _) = page.post("/docs", json!({ "path": path })).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
    }
    for path in ["missing/kit.json", "..%2F..%2Fdocs/a.md"] {
        let (status, _) = page.get(&format!("/kits/{path}")).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
    }
    fs::remove_dir_all(outside).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn an_earlier_version_comes_back_from_git() {
    let page = Page::open().await;
    page.git(&["init", "-q"]);
    page.git(&["config", "user.name", "Robin Vale"]);
    // The person's name is the one git has for this folder.
    let workspace = page.get("/workspace?docs=none").await.1;
    assert_eq!(workspace["person"], "Robin Vale");
    assert_eq!(workspace["docs"], json!([]));
    page.git(&["add", "docs/a.md"]);
    page.git(&["commit", "-qm", "First words"]);
    fs::write(page.root.join("docs/a.md"), "# Plan\n\nOther words.\n").unwrap();
    let (_, answer) = page.get("/history?doc=docs/a.md").await;
    let versions = answer["versions"].as_array().unwrap();
    let commit = versions.iter().find(|version| version["kind"] == "git").unwrap();
    assert_eq!((&commit["message"], &commit["author"]), (&json!("First words"), &json!("Dana")));
    let asked = json!({ "path": "docs/a.md", "id": commit["id"] });
    let (status, _) = page.post("/history/restore", asked).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page.file("docs/a.md"), "# Plan\n\nApprovals take four days.\n");
    // What was there before is kept.
    let (_, answer) = page.get("/history?doc=docs/a.md").await;
    let versions = answer["versions"].as_array().unwrap();
    let mut texts = Vec::new();
    for version in versions {
        let id = version["id"].as_str().unwrap();
        texts.push(page.get(&format!("/history/version?doc=docs/a.md&id={id}")).await.1);
    }
    assert!(texts.iter().any(|text| text.to_string().contains("Other words.")), "{texts:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_versions_of_a_file_it_was_made_like_are_left_out() {
    let page = Page::open().await;
    page.git(&["init", "-q"]);
    let lines: String = (0..20).map(|n| format!("Line {n}.\n\n")).collect();
    let commit = |name: &str, text: String, message: &str| {
        fs::write(page.root.join(name), text).unwrap();
        page.git(&["add", "."]);
        page.git(&["commit", "-qm", message]);
    };
    commit("budget.md", lines.clone(), "Add the budget");
    commit("hiring.md", format!("{lines}Hiring.\n"), "Add hiring");
    page.git(&["mv", "hiring.md", "team.md"]);
    commit("team.md", format!("{lines}The team.\n"), "Call it the team");
    let (_, answer) = page.get("/history?doc=team.md").await;
    let versions = answer["versions"].as_array().unwrap();
    let of_git: Vec<_> = versions.iter().filter(|version| version["kind"] == "git").collect();
    let messages: Vec<_> = of_git.iter().map(|version| version["message"].clone()).collect();
    assert_eq!(messages, ["Call it the team", "Add hiring"]);
    let id = of_git[1]["id"].as_str().unwrap();
    let (_, text) = page.get(&format!("/history/version?doc=team.md&id={id}")).await;
    assert!(text.to_string().contains("Hiring."), "{text}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_section_is_drawn_for_other_canvases() {
    let page = Page::open().await;
    let text = "# Plan\n\nIntro.\n\n## Costs & time\n\nFour **days**.\n\n## Later\n\nNothing.\n";
    fs::write(page.root.join("docs/b.md"), text).unwrap();
    let asked = |src: &str, view: Option<&str>| EmbedRef {
        kind: "doc".into(),
        src: src.into(),
        view: view.map(str::to_string),
    };
    let draw = async |src, view| page.engine.embed(&asked(src, view), 600.0, 400.0).await;

    let whole = draw("docs/b.md", None).await;
    assert_eq!((whole.title.as_str(), whole.problem), ("Plan", None));
    assert_eq!(whole.live, ["doc:docs/b.md"]);
    let section = draw("docs/b.md", Some("costs--time")).await;
    assert_eq!(section.title, "Costs & time");
    assert!(section.svg.contains("Four") && section.svg.contains("days"), "{}", section.svg);
    assert!(!section.svg.contains("Intro") && !section.svg.contains("Later"));
    for (src, view) in [("docs/b.md", Some("gone")), ("docs/none.md", None), ("secret.txt", None)] {
        assert!(draw(src, view).await.problem.is_some(), "{src}");
    }
    assert!(!page.root.join("docs/none.md").exists());

    let views = page.canvas.embed_views(&page.engine, "docs/b.md").await.unwrap();
    let views: Vec<_> = views.iter().map(|one| &*one.view).collect();
    assert_eq!(views, ["plan", "costs--time", "later"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_part_of_another_file_is_placed_at_the_end() {
    let page = Page::open().await;
    fs::write(page.root.join("docs/c.md"), "# Plan\n\n## Costs\n\nAs of today.\n").unwrap();
    let block = EmbedRef {
        kind: "sheet".into(),
        src: "100% costs.sheet".into(),
        view: Some("Costs!A1:B2".into()),
    };
    let files = page.canvas.files().unwrap();
    let at = files.place(&page.engine, "docs/c.md", &block, &EmbedView::default()).await.unwrap();
    assert_eq!(at, "~0");
    page.engine.docs.flush_all().await;
    let text = page.file("docs/c.md");
    let line = ":::embed{src=\"../100%25 costs.sheet\" kind=sheet view=Costs!A1:B2 height=414}";
    assert!(text.starts_with("# Plan\n\n## Costs\n\nAs of today.\n\n"), "{text}");
    assert!(text.contains(line), "{text}");
    let uses = files.uses(&page.engine, "docs/c.md").unwrap();
    assert_eq!(uses.len(), 1);
    assert_eq!(uses[0].path, "100% costs.sheet");
    assert_eq!(uses[0].place.as_ref().unwrap().words, "Costs");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_is_kept_beside_its_document() {
    let page = Page::open().await;
    let png = b"\x89PNG\r\n\x1a\n and the rest".to_vec();
    let address = "/assets?doc=docs/a.md&name=..%2FMy%20picture.png";
    let (status, answer) = page.send("POST", address, png.clone()).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    let kept: Vec<_> = fs::read_dir(page.root.join("docs/a.canvas/assets")).unwrap().collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(fs::read(kept[0].as_ref().unwrap().path()).unwrap(), png);
}

/// What the address for embedded pages answers, as text.
fn ask_frame(frame: &str, host: Option<&str>, path: &str) -> String {
    let (address, token) = frame.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let mut stream = TcpStream::connect(address).unwrap();
    let host = host.unwrap_or(address);
    let path = path.replace("TOKEN", token);
    write!(stream, "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    answer
}

#[tokio::test(flavor = "multi_thread")]
async fn an_embedded_page_is_sandboxed_at_an_address_of_its_own() {
    let page = Page::open().await;
    fs::write(page.root.join("docs/page.html"), "<h1>Embedded</h1>").unwrap();
    let (_, workspace) = page.get("/workspace").await;
    let frame = workspace["frame"].as_str().unwrap();
    let answer = ask_frame(frame, None, "/TOKEN/repo/docs/page.html");
    assert!(
        answer.starts_with("HTTP/1.1 200") && answer.ends_with("<h1>Embedded</h1>"),
        "{answer}"
    );
    for rule in ["default-src 'none'", "connect-src 'none'", "sandbox allow-scripts"] {
        assert!(answer.contains(rule), "{rule}: {answer}");
    }
    for (host, path) in [
        (None, "/wrong/repo/docs/page.html"),
        (None, "/repo/docs/page.html"),
        (None, "/TOKEN/repo/.doc-canvas/studio.json"),
        (None, "/TOKEN/repo/..%2F..%2Fetc%2Fpasswd"),
        (Some("elsewhere.example"), "/TOKEN/repo/docs/page.html"),
    ] {
        let answer = ask_frame(frame, host, path);
        assert!(answer.starts_with("HTTP/1.1 4"), "{path}: {answer}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_home_page_copies_and_deletes_with_all_side_files() {
    let page = Page::open().await;
    let write = |path: &str, text: &[u8]| {
        let file = page.root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    };
    write("docs/pic.md", b"# Trip\n\n![Sea](pic.canvas/assets/sea.png)\n");
    write("docs/pic.canvas/assets/sea.png", b"sea");
    write("docs/pic.canvas/comments/c1.json", b"{}");
    write("docs/pic.canvas/review.json", b"{ \"state\": \"approved\" }");
    write("old.md", b"caf\xe9\n");

    let (_, answer) = page.get("/home").await;
    let find = |path: &str| {
        let docs = answer["docs"].as_array().unwrap();
        docs.iter().find(|doc| doc["path"] == path).unwrap().clone()
    };
    let doc = find("docs/pic.md");
    assert_eq!((&doc["title"], &doc["words"]), (&json!("Trip"), &json!(1)));
    assert_eq!(doc["reviewState"], "approved");
    assert_eq!(doc["start"], "# Trip\n\n![Sea](pic.canvas/assets/sea.png)\n");
    let old = find("old.md");
    assert!(old["problem"].as_str().unwrap().contains("UTF-8"), "{old}");
    assert_eq!(old.get("start"), None);
    let (_, answer) = page.get("/exists?doc=old.md").await;
    assert_eq!(answer["exists"], true);
    assert!(answer["problem"].is_string());

    // A copy, twice.
    for name in ["pic-copy", "pic-copy-2"] {
        let (status, answer) = page.post("/copy", json!({ "path": "docs/pic.md" })).await;
        assert_eq!(
            (status, answer),
            (StatusCode::OK, json!({ "path": format!("docs/{name}.md") }))
        );
        assert_eq!(
            page.file(&format!("docs/{name}.md")),
            format!("# Trip\n\n![Sea]({name}.canvas/assets/sea.png)\n")
        );
        assert_eq!(page.file(&format!("docs/{name}.canvas/assets/sea.png")), "sea");
        assert!(!page.root.join(format!("docs/{name}.canvas/comments")).exists());
    }

    // Deleted while it is open in the engine, and brought back.
    page.post("/docs", json!({ "path": "docs/pic.md" })).await;
    let (status, answer) = page.post("/delete", json!({ "path": "docs/pic.md" })).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    let id = answer["id"].clone();
    assert!(!page.root.join("docs/pic.md").exists() && !page.root.join("docs/pic.canvas").exists());
    let (_, answer) = page.get("/exists?doc=docs/pic.md").await;
    assert_eq!(answer, json!({ "exists": false }));
    let (status, _) = page.post("/delete", json!({ "path": "docs/pic.md" })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    write("docs/pic.md", b"# Another\n");
    let (status, answer) = page.post("/undelete", json!({ "id": id })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(answer["error"].as_str().unwrap().contains("something else is at docs/pic.md"));
    fs::remove_file(page.root.join("docs/pic.md")).unwrap();
    let (_, home) = page.get("/home").await;
    let gone = &home["deleted"][0];
    assert_eq!((&gone["id"], &gone["path"]), (&id, &json!("docs/pic.md")));
    assert_eq!(gone["title"], "Trip");
    assert!(gone["deletedAt"].is_string());
    let (status, _) = page.post("/undelete", json!({ "id": id })).await;
    assert_eq!(status, StatusCode::OK);
    assert!(page.file("docs/pic.md").starts_with("# Trip"));
    assert_eq!(page.file("docs/pic.canvas/assets/sea.png"), "sea");
    assert_eq!(page.file("docs/pic.canvas/comments/c1.json"), "{}");
    // To a folder that is gone.
    write("trips/sea.md", b"# Sea\n");
    write("trips/sea.canvas/assets/sea.png", b"sea");
    let (_, answer) = page.post("/delete", json!({ "path": "trips/sea.md" })).await;
    fs::remove_dir(page.root.join("trips")).unwrap();
    let (status, _) = page.post("/undelete", json!({ "id": answer["id"] })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page.file("trips/sea.canvas/assets/sea.png"), "sea");

    write("split.md", b"<<<<<<< a\nOne\n=======\nTwo\n>>>>>>> b\n");
    let (status, answer) = page.post("/copy", json!({ "path": "split.md" })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(answer["error"].as_str().unwrap().contains("git conflict"));
    assert!(!page.root.join("split-copy.md").exists());

    for id in ["", "..", "nothing"] {
        let (status, _) = page.post("/undelete", json!({ "id": id })).await;
        assert!(status.is_client_error());
    }
}
