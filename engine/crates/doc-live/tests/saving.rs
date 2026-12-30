//! A save that stops halfway: the program was killed, or the disk is full.

use canvas_engine::Persist;
use canvas_engine::testing::Saving;
use doc_live::{
    Author, Live, Suggestion, accept_suggestion, find_quote, inline_from_markdown,
    list_suggestions, origin, reject_suggestion, replace_inline,
};
use doc_markdown::Suggestions::{Accepted, Original};
use doc_model::Mark;
use serde_json::{Map, Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use yrs::Doc;

const TEXT: &str = "# Plan\n\nThe quick fox jumps.\n\nAlpha beta gamma.\n\nThe last line.\n";

/// Stores documents as the canvas does, without its snapshots.
struct Store {
    root: PathBuf,
    own: Mutex<Option<Arc<Live>>>,
    /// The document that any store opened last.
    last: Arc<Mutex<Option<Arc<Live>>>>,
}

impl Persist for Store {
    fn load(&self, key: &str, doc: &Doc) -> anyhow::Result<()> {
        let name = key.trim_start_matches("doc:");
        let live = Live::open(doc, &self.root.join(name), &self.root.join("a.canvas"))?;
        let live = Arc::new(live);
        *self.own.lock().unwrap() = Some(live.clone());
        *self.last.lock().unwrap() = Some(live);
        Ok(())
    }

    fn save(&self, _: &str, _: &Doc) -> anyhow::Result<Vec<PathBuf>> {
        Ok(live(&self.own).save()?)
    }

    fn watch_paths(&self, _: &str) -> Vec<PathBuf> {
        vec![self.root.clone()]
    }

    fn merge_from_disk(&self, _: &str, _: &Doc, _: &[PathBuf]) -> anyhow::Result<()> {
        Ok(live(&self.own).merge_from_disk()?)
    }
}

fn live(open: &Mutex<Option<Arc<Live>>>) -> Arc<Live> {
    open.lock().unwrap().clone().expect("a document")
}

struct Project(PathBuf);

impl Project {
    /// A document with two suggestions and a comment.
    fn new() -> Self {
        let root = std::env::temp_dir().join(doc_live::new_id('d'));
        fs::create_dir_all(&root).expect("a folder");
        fs::write(root.join("a.md"), TEXT).expect("a file");
        let live = Live::open(&Doc::new(), &root.join("a.md"), &root.join("a.canvas"));
        let live = live.expect("a document");
        suggest(&live, "s_1", "quick", "slow");
        suggest(&live, "s_2", "last", "final");
        comment(&live, "c_1", "beta");
        live.save().expect("saved");
        Self(root)
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn suggest(live: &Live, id: &str, quote: &str, new: &str) {
    let suggestion = Suggestion {
        id: id.into(),
        author: Author::claude(),
        reason: "Clearer".into(),
        created_at: "2026-12-22T10:00:00.000Z".into(),
    };
    live.set_suggestion(&suggestion, origin::TOOL);
    replace(live, quote, new, Some(&suggestion));
}

fn replace(live: &Live, quote: &str, new: &str, by: Option<&Suggestion>) {
    live.edit(origin::TOOL, |tr| {
        let content = inline_from_markdown(new)?;
        let range = find_quote(&tr.doc, quote)?;
        replace_inline(tr, range, &content, by)
    })
    .expect("a change that fits");
}

fn comment(live: &Live, id: &str, quote: &str) {
    let first = json!({
        "id": id, "threadId": id, "author": { "kind": "person", "name": "Ann" }, "body": "Why?",
        "createdAt": "2026-12-22T10:00:00.000Z",
    });
    let anchor = json!({ "quote": quote, "prefix": "", "suffix": "" });
    let thread = json!({ "id": id, "anchor": anchor, "status": "open", "comments": [first] });
    live.set_thread(id, &thread, origin::PERSON);
    live.edit(origin::PERSON, |tr| {
        let range = find_quote(&tr.doc, quote)?;
        let attrs = Map::from_iter([("id".to_owned(), Value::from(id))]);
        Ok(tr.add_mark(range.from, range.to, &Mark::new("comment", Some(&attrs))?)?)
    })
    .expect("a change that fits");
}

/// Stops the save of an edit at each step, and gives the texts that a check then sees: as the file has it
/// and as it is with every suggestion.
async fn stop(edit: impl Fn(&Live), check: impl Fn(&Live, &str)) -> Vec<PathBuf> {
    let project = Project::new();
    let last = Arc::new(Mutex::new(None));
    let saving = Saving {
        project: &project.0,
        key: "doc:a.md",
        persist: &|root: &Path| {
            Arc::new(Store { root: root.into(), own: Mutex::default(), last: last.clone() })
        },
        edit: &|_| edit(&live(&last)),
        check: &|stopped| {
            let at = format!("after {} of {}, before {:?}", stopped.done, stopped.of, stopped.next);
            check(&live(&last), &at);
        },
    };
    saving.stop_everywhere().await
}

fn text(live: &Live) -> (String, String) {
    let text = |how| live.markdown(how).expect("Markdown");
    (text(Original), text(Accepted))
}

fn open_suggestions(live: &Live) -> Vec<String> {
    let node = live.node().expect("a document");
    list_suggestions(&node).into_iter().map(|one| one.id).collect()
}

fn accept(live: &Live, id: &str) {
    live.edit(origin::PERSON, |tr| Ok(accept_suggestion(tr, id)?)).expect("accepted");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_suggestion_that_is_accepted_ends_with_its_words_once() {
    let files = stop(
        |live| accept(live, "s_1"),
        |live, at| {
            let (_, all) = text(live);
            assert_eq!(all, TEXT.replace("quick", "slow").replace("last", "final"), "{at}");
            assert!(open_suggestions(live).contains(&"s_2".into()), "{at}");
        },
    )
    .await;
    assert_eq!(files.len(), 3, "{files:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_suggestion_that_is_rejected_leaves_the_text() {
    stop(
        |live| {
            live.edit(origin::PERSON, |tr| Ok(reject_suggestion(tr, "s_1")?)).expect("rejected");
        },
        |live, at| {
            assert_eq!(text(live).0, TEXT, "{at}");
            assert!(open_suggestions(live).contains(&"s_2".into()), "{at}");
        },
    )
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_text_a_new_suggestion_and_a_comment_lose_nothing_older() {
    let files = stop(
        |live| {
            replace(live, "gamma", "delta", None);
            accept(live, "s_2");
            suggest(live, "s_3", "jumps", "leaps");
            comment(live, "c_2", "fox");
        },
        |live, at| {
            let (now, all) = text(live);
            assert!(now.contains("quick fox jumps"), "{at}: {now}");
            assert!(all.contains("The slow fox") && all.contains("The final line."), "{at}: {all}");
            let ids: Vec<_> = live.threads().iter().map(|one| one["id"].clone()).collect();
            assert!(ids.contains(&json!("c_1")), "{at}: {ids:?}");
            assert!(live.threads().iter().all(|one| one["status"] == "open"), "{at}");
        },
    )
    .await;
    assert_eq!(files.len(), 6, "{files:?}");
}
