//! How what people ask in the pages reaches Claude, with the files that the hooks read and write.

use canvas_engine::yrs::{Any, Map, Transact};
use canvas_engine::{Content, Engine, EngineConfig, Fonts, Module, docs::peer_origin};
use doc_canvas::{Assets, Canvas};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

struct Session {
    root: PathBuf,
    engine: Arc<Engine>,
    canvas: Arc<Canvas>,
}

fn folder() -> PathBuf {
    static NUMBER: AtomicUsize = AtomicUsize::new(0);
    let number = NUMBER.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!("doc-canvas-{}-{number}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("a.md"), "# Plan\n\nApprovals take four days.\n").unwrap();
    fs::write(root.join("b.md"), "# Other\n").unwrap();
    root
}

fn comment(id: &str, body: &str) -> Value {
    json!({
        "id": id, "threadId": id, "author": { "kind": "person", "name": "Dana" }, "body": body,
        "createdAt": "2026-01-02T03:04:05.000Z",
    })
}

impl Session {
    async fn start(root: &std::path::Path) -> Self {
        let mut config = EngineConfig::from_env("doc-canvas", "0", "test", 0);
        config.root = root.into();
        config.state_dir = root.join(".doc-canvas");
        let canvas = Arc::new(Canvas::new(root.into(), Assets::default()));
        let engine = Engine::new(config, vec![canvas.clone()], Fonts::new()).unwrap();
        canvas.start(&engine).await;
        Self { root: root.into(), engine, canvas }
    }

    /// The summary and the text that a tool answers with.
    async fn call(&self, name: &str, args: Value) -> (Value, String) {
        let answer = self.canvas.call(&self.engine, name, args).await.unwrap();
        let [Content::Text(summary), Content::Text(text)] = &*answer.content else { panic!() };
        (serde_json::from_str(summary).unwrap(), text.clone())
    }

    /// What a person posts in the page.
    async fn post(&self, path: &str, id: &str, thread: &Value) {
        let document = self.engine.docs.open(&format!("doc:{path}")).await.unwrap();
        let threads = document.doc().get_or_insert_map("threads");
        let thread: Any = serde_json::from_value(thread.clone()).unwrap();
        let mut txn = document.doc().transact_mut_with(peer_origin(1));
        threads.insert(&mut txn, id, thread);
    }

    async fn ask(&self, path: &str, id: &str, body: &str) {
        self.post(path, id, &thread(&[comment(id, body)])).await;
    }

    async fn shown(&self, path: &str, name: &str) -> Value {
        // The page hears of it a round later at most.
        let document = self.engine.docs.open(&format!("doc:{path}")).await.unwrap();
        self.canvas.refresh(&self.engine);
        let meta = document.doc().get_or_insert_map("meta");
        let value = meta.get(&document.doc().transact(), name);
        value.map_or(Value::Null, |value| match value {
            canvas_engine::yrs::Out::Any(value) => serde_json::to_value(value).unwrap(),
            _ => Value::Null,
        })
    }

    fn studio(&self) -> Value {
        self.canvas.refresh(&self.engine);
        let file = format!(".doc-canvas/studios/{}.json", std::process::id());
        serde_json::from_str(&fs::read_to_string(self.root.join(file)).unwrap()).unwrap()
    }

    fn write(&self, path: &str, value: &Value) {
        let path = self.root.join(".doc-canvas").join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, value.to_string()).unwrap();
    }

    /// The file of the claim on the only request there is.
    fn claim(&self) -> Option<PathBuf> {
        let claims = fs::read_dir(self.root.join(".doc-canvas/claims")).ok()?;
        claims.flatten().map(|entry| entry.path()).next()
    }

    fn listen(&self) {
        let serves = [self.studio()["instance"].clone()];
        let file = json!({ "pid": std::process::id(), "serves": serves });
        self.write("listeners/one.json", &file);
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn thread(comments: &[Value]) -> Value {
    json!({
        "id": comments[0]["id"],
        "anchor": { "quote": "four days", "prefix": "", "suffix": "" },
        "status": "open",
        "comments": comments,
    })
}

#[tokio::test]
async fn a_request_from_a_page_is_there_for_the_hook_until_claude_reads_it() {
    let session = Session::start(&folder()).await;
    session.call("open_doc", json!({ "path": "a.md" })).await;
    session.ask("a.md", "c_1", "@Claude is this right?").await;
    session.ask("a.md", "c_2", "Nice, Dana").await;
    let studio = session.studio();
    let posted = json!([{
        "doc": "a.md", "threadId": "c_1", "commentId": "c_1", "author": "Dana",
        "quote": "four days", "body": "@Claude is this right?",
        "createdAt": "2026-01-02T03:04:05.000Z",
    }]);
    assert_eq!(studio["posted"], posted);
    assert_eq!(studio["open"], json!(["a.md"]));
    assert_eq!(session.shown("a.md", "claudeSeen").await, json!([]));

    let (summary, text) = session.call("get_feedback", json!({})).await;
    assert_eq!(summary, json!({ "count": 1 }));
    let expected = "a.md · thread c_1 on \"four days\"\n  - Dana: @Claude is this right?";
    assert_eq!(text, expected);
    assert_eq!(session.shown("a.md", "claudeSeen").await, json!(["c_1"]));
    // It does not come again, and what is asked after it does.
    let wait = json!({ "timeoutSec": 1 });
    let (summary, _) = session.call("await_requests", wait.clone()).await;
    assert_eq!(summary, json!({ "count": 0, "timedOut": true }));
    let more = [comment("c_1", "@Claude is this right?"), comment("c_3", "And the budget?")];
    session.post("a.md", "c_1", &thread(&more)).await;
    let (summary, text) = session.call("await_requests", wait).await;
    assert_eq!(summary, json!({ "count": 1, "timedOut": false }));
    assert!(text.ends_with("  - Dana: And the budget?"), "{text}");
}

#[tokio::test]
async fn a_comment_from_the_disk_or_an_opened_thread_wakes_nobody() {
    let root = folder();
    let mut file = comment("c_1", "@claude look");
    file["anchor"] = json!({ "quote": "four days", "prefix": "", "suffix": "" });
    file["status"] = "resolved".into();
    fs::create_dir_all(root.join("a.canvas/comments")).unwrap();
    fs::write(root.join("a.canvas/comments/c_1.json"), file.to_string()).unwrap();
    let session = Session::start(&root).await;
    session.call("open_doc", json!({ "path": "a.md" })).await;
    session.ask("a.md", "c_1", "@claude look").await;
    assert_eq!(session.studio()["posted"], json!([]));
    // The page says that it waits until Claude looks, and a tool finds it.
    assert_eq!(session.shown("a.md", "claudeQueued").await, json!(["c_1"]));
    assert_eq!(session.call("get_feedback", json!({})).await.0, json!({ "count": 1 }));
}

#[tokio::test]
async fn a_page_says_whether_claude_listens() {
    let session = Session::start(&folder()).await;
    session.call("open_doc", json!({ "path": "a.md" })).await;
    session.call("open_doc", json!({ "path": "b.md" })).await;
    assert_eq!(session.shown("a.md", "claudeListening").await, false);
    let instance = session.studio()["instance"].as_str().unwrap().to_owned();
    let declined = json!({ "pid": std::process::id(), "why": "once" });
    session.write(&format!("studios/{instance}.declined"), &declined);
    assert_eq!(session.shown("a.md", "claudeDeaf").await, "once");

    // While Claude waits for one document, only that one says so.
    let wait = async {
        session.call("await_requests", json!({ "path": "a.md", "timeoutSec": 1 })).await;
    };
    let look = async {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(session.studio()["awaiting"], json!(["a.md"]));
        assert_eq!(session.shown("a.md", "claudeListening").await, true);
        assert_eq!(session.shown("b.md", "claudeListening").await, false);
    };
    tokio::join!(wait, look);
    assert_eq!(session.studio()["awaiting"], json!([]));
    assert_eq!(session.shown("a.md", "claudeListening").await, false);

    session.listen();
    assert_eq!(session.shown("b.md", "claudeListening").await, true);
    assert_eq!(session.shown("b.md", "claudeDeaf").await, Value::Null);

    // The hook wakes Claude and ends. Until Claude reads the request, that is no gap.
    session.ask("a.md", "c_1", "@claude look").await;
    fs::remove_file(session.root.join(".doc-canvas/listeners/one.json")).unwrap();
    session.canvas.refresh(&session.engine);
    session.call("get_feedback", json!({})).await;
    let claim = session.claim().unwrap();
    fs::write(&claim, json!({ "instance": instance, "wake": true }).to_string()).unwrap();
    assert_eq!(session.shown("a.md", "claudeListening").await, true);
    assert_eq!(session.shown("a.md", "claudeSeen").await, json!([]));
    session.call("get_feedback", json!({})).await;
    assert_eq!(session.shown("a.md", "claudeListening").await, false);
    assert_eq!(session.shown("a.md", "claudeSeen").await, json!(["c_1"]));

    session.canvas.stop(&session.engine).await;
    assert_eq!(session.shown("a.md", "claudeListening").await, false);
    let left: Vec<_> = fs::read_dir(session.root.join(".doc-canvas")).unwrap().flatten().collect();
    assert!(left.iter().all(|entry| entry.file_name() != "studio.json"));
}

#[tokio::test]
async fn a_request_that_another_session_has_is_left_to_it() {
    let session = Session::start(&folder()).await;
    session.call("open_doc", json!({ "path": "a.md" })).await;
    session.ask("a.md", "c_1", "@claude look").await;
    session.call("get_feedback", json!({})).await;
    // The claim is now another session's, which runs.
    let claim = session.claim().unwrap();
    fs::write(&claim, json!({ "instance": "theirs" }).to_string()).unwrap();
    let theirs = json!({ "pid": std::process::id(), "instance": "theirs" });
    session.write("studios/theirs.json", &theirs);

    let (summary, text) = session.call("get_feedback", json!({})).await;
    assert_eq!(summary, json!({ "count": 0, "withAnotherSession": 1 }));
    let more = "1 more is with another session; give the doc's path to see it.";
    assert_eq!(text, format!("Nothing is waiting on you.\n\n{more}"));
    let (summary, text) = session.call("get_feedback", json!({ "path": "a.md" })).await;
    assert_eq!(summary, json!({ "count": 0, "withAnotherSession": 1 }));
    assert!(
        text.contains("Another session is already answering thread c_1. Leave it to"),
        "{text}"
    );
    let (summary, _) = session.call("await_requests", json!({ "timeoutSec": 1 })).await;
    assert_eq!(summary["count"], 0);

    // Once that session has ended, the request is for anyone.
    fs::remove_file(session.root.join(".doc-canvas/studios/theirs.json")).unwrap();
    assert_eq!(session.call("get_feedback", json!({})).await.0, json!({ "count": 1 }));
    let held = fs::read_to_string(claim).unwrap();
    assert!(held.contains(session.studio()["instance"].as_str().unwrap()), "{held}");
}

#[tokio::test]
async fn a_request_in_the_page_of_another_session_is_for_that_one_while_it_listens() {
    let session = Session::start(&folder()).await;
    let mut file = comment("c_1", "@claude look");
    file["anchor"] = json!({ "quote": "four days", "prefix": "", "suffix": "" });
    fs::create_dir_all(session.root.join("b.canvas/comments")).unwrap();
    fs::write(session.root.join("b.canvas/comments/c_1.json"), file.to_string()).unwrap();
    let mut theirs = json!({
        "pid": std::process::id(), "instance": "theirs", "awaiting": ["b.md"],
        "posted": [{ "doc": "b.md", "threadId": "c_1", "commentId": "c_1", "body": "@claude look" }],
    });
    session.write("studios/theirs.json", &theirs);
    let (summary, _) = session.call("get_feedback", json!({})).await;
    assert_eq!(summary, json!({ "count": 0, "withAnotherSession": 1 }));
    theirs["awaiting"] = json!([]);
    session.write("studios/theirs.json", &theirs);
    assert_eq!(session.call("get_feedback", json!({})).await.0, json!({ "count": 1 }));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_list_of_every_kind_says_what_waits_in_a_document() {
    let root = folder();
    let write = |name: &str, value: Value| {
        let file = root.join("a.canvas").join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, value.to_string()).unwrap();
    };
    let session = Session::start(&root).await;
    let mut answer = comment("c2", "Three days.");
    answer["author"] = json!({ "kind": "claude", "name": "Claude" });
    answer["threadId"] = json!("c1");
    let mut first = comment("c1", "How long now?");
    first["anchor"] = json!({ "quote": "four days", "prefix": "", "suffix": "" });
    first["status"] = json!("open");
    write("comments/c1.json", first);
    write("comments/c2.json", answer);
    for (id, kind) in [("s1", "claude"), ("s2", "person")] {
        write(
            &format!("suggestions/{id}.json"),
            json!({ "author": { "kind": kind, "name": "A" } }),
        );
    }
    let all = session.canvas.call(&session.engine, "list_docs", json!({ "everything": true }));
    let all = all.await.unwrap();
    let Content::Text(all) = &all.content[0] else { panic!() };
    let line = "\"Plan\" · 5 words · waiting for the person: 1 suggestion and 1 answer · http";
    assert!(all.contains(line), "{all}");
    fs::remove_dir_all(root).unwrap();
}
