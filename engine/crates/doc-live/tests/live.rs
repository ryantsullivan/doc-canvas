//! An open document and its files.

use doc_live::{
    Author, Edit, Live, Range, ReviewState, Suggestion, accept_suggestion, blocks_from_markdown,
    find_quote, has_conflicts, inline_from_markdown, list_suggestions, origin, replace_blocks,
    replace_inline,
};
use doc_markdown::Suggestions::{Accepted, Original};
use doc_model::{Mark, Transform, Visit};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::PathBuf;
use yrs::undo::UndoManager;
use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, Map as _, ReadTxn, StateVector, Text, Transact, Update, XmlFragment};

const CONFLICTED: &str = "<<<<<<< HEAD\nMine.\n=======\nTheirs.\n>>>>>>> branch\n";

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let path = std::env::temp_dir().join(doc_live::new_id('d'));
        fs::create_dir_all(&path).expect("a folder");
        Self(path)
    }

    fn with(text: &str) -> (Self, Live) {
        let folder = Self::new();
        folder.write("a.md", text);
        let live = folder.open();
        (folder, live)
    }

    fn open(&self) -> Live {
        Live::open(&Doc::new(), &self.0.join("a.md"), &self.0.join("a.canvas")).expect("a document")
    }

    fn write(&self, name: &str, text: &str) {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
        fs::write(path, text).expect("a file");
    }

    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.0.join(name)).expect("a file")
    }

    fn json(&self, name: &str) -> Value {
        serde_json::from_str(&self.read(name)).expect("JSON")
    }

    fn remove(&self, name: &str) {
        fs::remove_file(self.0.join(name)).expect("a file");
    }

    fn names(&self, name: &str) -> Vec<String> {
        let entries = fs::read_dir(self.0.join(name)).expect("a folder");
        let names = entries.map(|entry| entry.expect("a file").file_name().into_string());
        let mut names: Vec<_> = names.map(|name| name.expect("a name")).collect();
        names.sort();
        names
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn by_claude(id: &str) -> Suggestion {
    Suggestion {
        id: id.into(),
        author: Author::claude(),
        reason: "Clearer".into(),
        created_at: "2026-12-22T10:00:00.000Z".into(),
    }
}

fn change(live: &Live, origin: &'static str, quote: &str, new: &str, by: Option<&Suggestion>) {
    let change = |tr: &mut Transform| {
        let content = inline_from_markdown(new)?;
        let range = find_quote(&tr.doc, quote)?;
        replace_inline(tr, range, &content, by)
    };
    live.edit(origin, change).expect("a change that fits");
}

fn save(live: &Live) -> Vec<PathBuf> {
    live.save().expect("saved")
}

fn text(live: &Live) -> String {
    live.markdown(Original).expect("Markdown")
}

fn accepted(live: &Live) -> String {
    live.markdown(Accepted).expect("Markdown")
}

/// The text that has comments.
fn commented(live: &Live) -> String {
    let mut text = String::new();
    live.node().expect("a document").visit(|Visit { node, .. }| {
        if node.is_text() && node.marks().iter().any(|mark| mark.name() == "comment") {
            text += node.text();
        }
        true
    });
    text
}

fn comment(id: &str, thread: &str, minute: usize) -> Value {
    json!({
        "id": id,
        "threadId": thread,
        "author": { "kind": "person", "name": "Ann" },
        "body": id,
        "createdAt": format!("2026-12-22T10:0{minute}:00.000Z"),
    })
}

fn thread(comments: &[Value]) -> Value {
    let anchor = json!({ "quote": "beta", "prefix": "Alpha ", "suffix": " gamma." });
    json!({
        "id": comments[0]["threadId"], "anchor": anchor, "status": "open", "comments": comments,
    })
}

fn comment_ids(live: &Live, id: &str) -> Vec<String> {
    let threads = live.threads();
    let thread = threads.iter().find(|thread| thread["id"] == id).expect("the thread");
    let comments = thread["comments"].as_array().expect("comments");
    comments.iter().map(|comment| comment["id"].as_str().expect("an id").to_owned()).collect()
}

#[test]
fn a_file_is_written_only_when_it_changes() {
    let (folder, live) = Folder::with("Title\n=====\n\nBody.\n");
    assert!(save(&live).is_empty());
    change(&live, origin::TOOL, "Body.", "Body. More.", None);
    assert_eq!(save(&live), [folder.0.join("a.md")]);
    assert_eq!(folder.read("a.md"), "Title\n=====\n\nBody. More.\n");
    assert!(save(&live).is_empty());
    assert_eq!(folder.names(""), ["a.md"]);
}

#[test]
fn a_new_document_gets_a_file() {
    let folder = Folder::new();
    let live = folder.open();
    assert_eq!(text(&live), "");
    save(&live);
    assert_eq!(folder.names(""), ["a.md"]);
}

#[test]
fn suggestions_are_in_side_files_and_come_back() {
    let (folder, live) = Folder::with("The quick fox.\n");
    live.set_suggestion(&by_claude("s_1"), origin::TOOL);
    change(&live, origin::TOOL, "quick", "slow", Some(&by_claude("s_1")));
    save(&live);
    assert_eq!(folder.read("a.md"), "The quick fox.\n");
    assert_eq!(folder.names("a.canvas/suggestions"), ["s_1.json"]);
    let file = folder.json("a.canvas/suggestions/s_1.json");
    assert_eq!(file["reason"], "Clearer");
    assert_eq!(file["parts"][0]["insert"], "slow");

    let live = folder.open();
    let list = list_suggestions(&live.node().expect("a document"));
    assert_eq!((&*list[0].inserted, &*list[0].deleted), ("slow", "quick"));
    assert_eq!(accepted(&live), "The slow fox.\n");
    assert!(save(&live).is_empty());

    live.edit(origin::PERSON, |tr| Ok(accept_suggestion(tr, "s_1")?)).expect("accepted");
    save(&live);
    assert_eq!(folder.read("a.md"), "The slow fox.\n");
    assert!(folder.names("a.canvas/suggestions").is_empty());
}

#[test]
fn comments_are_in_side_files_and_find_their_text_again() {
    let (folder, live) = Folder::with("Alpha beta gamma.\n");
    let mut first = comment("c_1", "c_1", 0);
    first["from"] = json!("another version");
    live.set_thread("c_1", &thread(&[first, comment("c_2", "c_1", 1)]), origin::PERSON);
    live.edit(origin::PERSON, |tr| {
        let attrs = Map::from_iter([("id".to_owned(), "c_1".into())]);
        Ok(tr.add_mark(7, 11, &Mark::new("comment", Some(&attrs))?)?)
    })
    .expect("a change that fits");
    save(&live);
    assert_eq!(folder.read("a.md"), "Alpha beta gamma.\n");
    assert_eq!(folder.names("a.canvas/comments"), ["c_1.json", "c_2.json"]);
    let first = folder.json("a.canvas/comments/c_1.json");
    assert_eq!(first["anchor"]["quote"], "beta");
    assert_eq!((&first["status"], &first["from"]), (&json!("open"), &json!("another version")));
    assert!(folder.json("a.canvas/comments/c_2.json").get("anchor").is_none());

    folder.write("a.md", "Intro. Alpha beta gamma.\n");
    let live = folder.open();
    assert_eq!(comment_ids(&live, "c_1"), ["c_1", "c_2"]);
    assert_eq!(commented(&live), "beta");
}

#[test]
fn comments_that_others_make_or_delete_come_in_and_new_ones_here_stay() {
    let (folder, live) = Folder::with("Alpha beta gamma.\n");
    let [first, second, third] =
        [("a1", 1), ("a2", 2), ("a3", 3)].map(|(id, minute)| comment(id, "a1", minute));
    live.set_thread("a1", &thread(&[first.clone(), second.clone()]), origin::PERSON);
    save(&live);

    live.set_thread("a1", &thread(&[first, second, third]), origin::PERSON);
    live.set_thread("b1", &thread(&[comment("b1", "b1", 4)]), origin::PERSON);
    folder.write("a.canvas/comments/a4.json", &comment("a4", "a1", 2).to_string());
    let mut pulled = comment("d1", "d1", 5);
    pulled["anchor"] = thread(&[comment("d1", "d1", 5)])["anchor"].clone();
    folder.write("a.canvas/comments/d1.json", &pulled.to_string());
    folder.remove("a.canvas/comments/a2.json");
    live.merge_from_disk().expect("merged");
    assert_eq!(comment_ids(&live, "a1"), ["a1", "a4", "a3"]);
    assert_eq!(comment_ids(&live, "b1"), ["b1"]);
    assert_eq!(commented(&live), "beta");

    folder.remove("a.canvas/comments/d1.json");
    live.merge_from_disk().expect("merged");
    assert_eq!(live.threads().len(), 2);
    assert_eq!(commented(&live), "");
    save(&live);
    assert_eq!(folder.names("a.canvas/comments"), ["a1.json", "a3.json", "a4.json", "b1.json"]);
}

#[test]
fn replies_without_their_thread_are_left_alone() {
    let folder = Folder::new();
    folder.write("a.md", "Text.\n");
    folder.write("a.canvas/comments/c_2.json", &comment("c_2", "c_1", 1).to_string());
    let live = folder.open();
    change(&live, origin::TOOL, "Text.", "Text!", None);
    save(&live);
    assert_eq!(folder.names("a.canvas/comments"), ["c_2.json"]);
}

#[test]
fn a_side_file_with_half_a_letter_can_be_read() {
    let folder = Folder::new();
    folder.write("a.md", "Alpha beta gamma.\n");
    let mut file = comment("c_1", "c_1", 1);
    file["anchor"] = thread(&[comment("c_1", "c_1", 1)])["anchor"].clone();
    file["body"] = "BODY".into();
    let body = r"é \\ud83d \ud83d\ude00 \ud83d";
    folder.write("a.canvas/comments/c_1.json", &file.to_string().replace("BODY", body));
    let live = folder.open();
    assert_eq!(live.threads()[0]["comments"][0]["body"], "é \\ud83d 😀 \u{FFFD}");
}

#[test]
fn an_id_cannot_name_a_file_elsewhere() {
    let (folder, live) = Folder::with("Alpha beta gamma.\n");
    live.set_thread("x", &thread(&[comment("../../x", "x", 1)]), origin::PERSON);
    save(&live);
    assert_eq!(folder.names(""), ["a.md"]);
}

#[test]
fn a_change_on_disk_and_one_here_both_stay() {
    let (folder, live) = Folder::with("# A\n\nOne.\n\nTwo.\n");
    change(&live, origin::PERSON, "One.", "One. Typed.", None);
    folder.write("a.md", "# A\n\nOne.\n\nTwo, on disk.\n");
    live.merge_from_disk().expect("merged");
    assert_eq!(text(&live), "# A\n\nOne. Typed.\n\nTwo, on disk.\n");
}

#[test]
fn what_both_changed_becomes_a_suggestion() {
    let (folder, live) = Folder::with("Shared line.\n");
    change(&live, origin::PERSON, "Shared line.", "Shared line. Mine.", None);
    folder.write("a.md", "Shared line, theirs.\n");
    live.merge_from_disk().expect("merged");
    assert_eq!(text(&live), "Shared line. Mine.\n");
    assert_eq!(accepted(&live), "Shared line, theirs.\n");
    save(&live);
    assert_eq!(folder.names("a.canvas/suggestions").len(), 1);
}

#[test]
fn a_file_with_conflicts_is_never_written() {
    let (folder, live) = Folder::with("Base.\n\nOther.\n");
    folder.write("a.md", CONFLICTED);
    live.merge_from_disk().expect("merged");
    assert!(live.has_conflict());
    assert_eq!(live.meta("conflictText"), CONFLICTED);
    change(&live, origin::PERSON, "Other.", "Other!", None);
    assert!(save(&live).is_empty());
    assert!(live.replace_all("Older.\n", &[], None).is_err());
    assert_eq!(folder.read("a.md"), CONFLICTED);

    folder.write("a.md", "Theirs.\n\nOther.\n");
    live.merge_from_disk().expect("merged");
    assert!(!live.has_conflict());
    assert_eq!(live.meta("conflictText"), Value::Null);
    assert_eq!(text(&live), "Theirs.\n\nOther!\n");
}

#[test]
fn a_file_that_is_no_longer_utf8_is_left_alone_until_it_is_again() {
    let (folder, live) = Folder::with("Café.\n\nOther.\n");
    let latin = b"Caf\xe9, se\xf1or.\n\nOther.\n";
    fs::write(folder.0.join("a.md"), latin).unwrap();
    live.merge_from_disk().expect("nothing to merge");
    assert!(live.is_not_utf8());
    change(&live, origin::PERSON, "Other.", "Other!", None);
    assert!(save(&live).is_empty());
    assert_eq!(fs::read(folder.0.join("a.md")).unwrap(), latin);

    // Converted by a program that takes the old file away first.
    folder.remove("a.md");
    live.merge_from_disk().expect("nothing to merge");
    assert!(save(&live).is_empty());
    folder.write("a.md", "Café, señor.\n\nOther.\n");
    live.merge_from_disk().expect("merged");
    assert!(!live.is_not_utf8());
    save(&live);
    assert_eq!(folder.read("a.md"), "Café, señor.\n\nOther!\n");
}

#[test]
fn a_conflict_can_end_with_the_text_from_before_it() {
    let (folder, live) = Folder::with("Base.\n");
    folder.write("a.md", CONFLICTED);
    live.merge_from_disk().expect("merged");
    folder.write("a.md", "Base.\n");
    live.merge_from_disk().expect("merged");
    assert!(!live.has_conflict());
    assert!(save(&live).is_empty());
}

#[test]
fn the_text_chosen_for_a_conflict_is_written_as_it_is() {
    let (folder, live) = Folder::with(CONFLICTED);
    assert!(live.has_conflict());
    assert!(live.resolve_conflict(CONFLICTED).is_err());
    live.resolve_conflict("* Mine.\n").expect("resolved");
    assert!(!live.has_conflict());
    assert_eq!(folder.read("a.md"), "* Mine.\n");
    assert!(save(&live).is_empty());
}

#[test]
fn conflicts_are_found_with_any_line_ends_but_not_in_code() {
    assert!(has_conflicts(&CONFLICTED.replace('\n', "\r\n")));
    assert!(!has_conflicts(&format!("```diff\n{CONFLICTED}```\n")));
}

#[test]
fn the_review_state_is_in_its_file_and_in_the_status() {
    let (folder, live) = Folder::with("---\ntitle: A\nstatus: \"Draft\"\n---\n\nBody.\n");
    live.set_review_state(ReviewState::InReview, Some(("Ship it", "Ann")), origin::PERSON);
    save(&live);
    let written = "---\ntitle: A\nstatus: \"in-review\"\n---\n\nBody.\n";
    assert_eq!(folder.read("a.md"), written);
    let review = folder.json("a.canvas/review.json");
    assert_eq!((&review["state"], &review["reviewers"]), (&json!("in-review"), &json!([])));
    assert_eq!(review["decisions"][0]["decision"], "Ship it");

    // The page writes only the state.
    let live = folder.open();
    assert_eq!(live.review_state(), ReviewState::InReview);
    assert_eq!(live.meta("decisions"), review["decisions"]);
    assert!(save(&live).is_empty());
    live.set_meta("reviewState", &json!("approved"), origin::PERSON);
    save(&live);
    assert_eq!(folder.read("a.md"), written.replace("in-review", "approved"));
}

#[test]
fn a_status_is_read_from_the_frontmatter_and_others_are_left_alone() {
    let (_folder, live) = Folder::with("---\nstatus: In review\n---\n\nBody.\n");
    assert_eq!(live.review_state(), ReviewState::InReview);
    let (folder, live) = Folder::with("---\nstatus: accepted\n---\n\nBody.\n");
    assert_eq!(live.review_state(), ReviewState::Draft);
    live.set_review_state(ReviewState::Approved, None, origin::PERSON);
    save(&live);
    assert_eq!(folder.read("a.md"), "---\nstatus: accepted\n---\n\nBody.\n");
    assert_eq!(folder.json("a.canvas/review.json")["state"], "approved");
}

#[test]
fn only_claudes_changes_are_undone() {
    let (_folder, live) = Folder::with("One.\n\nTwo.\n");
    assert_eq!(live.meta("claudeUndo"), Value::Null);
    change(&live, origin::TOOL, "One.", "One, by Claude.", None);
    change(&live, origin::PERSON, "Two.", "Two, by Ann.", None);
    change(&live, origin::TOOL, "by Claude.", "by Claude again.", None);
    assert_eq!(live.meta("claudeUndo"), 2);
    assert_eq!(live.undo_claude(), Some(true));
    assert_eq!(text(&live), "One, by Claude.\n\nTwo, by Ann.\n");
    assert_eq!(live.undo_claude(), Some(true));
    assert_eq!(text(&live), "One.\n\nTwo, by Ann.\n");
    assert_eq!(live.meta("claudeUndo"), 0);
    assert_eq!(live.undo_claude(), None);
}

#[test]
fn what_the_person_wrote_in_claudes_words_stays() {
    let (_folder, live) = Folder::with("Mine.\n");
    let added = blocks_from_markdown("Claude one.\n\nClaude two.\n", None).expect("blocks");
    live.edit(origin::TOOL, |tr| {
        let end = tr.doc.content().size();
        Ok(tr.insert(end, added.clone())?)
    })
    .expect("a change that fits");
    // As the page does it: in the text itself.
    {
        let root = live.doc.get_or_insert_xml_fragment("default");
        let mut txn = live.doc.transact_mut_with("page");
        let paragraph = root.get(&txn, 1).and_then(|node| node.into_xml_element()).expect("one");
        let words = paragraph.get(&txn, 0).and_then(|node| node.into_xml_text()).expect("text");
        words.insert(&mut txn, 11, "My fix.");
    }
    assert_eq!(live.undo_claude(), Some(true));
    assert_eq!(text(&live), "Mine.\n\nMy fix.\n");
}

#[test]
fn what_someone_deleted_and_brought_back_goes_with_claudes_words() {
    let (_folder, live) = Folder::with("Mine.\n");
    change(&live, origin::TOOL, "Mine.", "Mine. Claude's.", None);
    let page = Doc::with_client_id(7);
    let root = page.get_or_insert_xml_fragment("default");
    let send = |from: &Doc, to: &Doc| {
        let update = from.transact().encode_state_as_update_v1(&StateVector::default());
        let update = Update::decode_v1(&update).expect("an update");
        to.transact_mut_with("page").apply_update(update).expect("applied");
    };
    send(&live.doc, &page);
    let copies = page.get_or_insert_map("copies");
    let mut theirs = UndoManager::<()>::with_options(yrs::undo::Options::default());
    theirs.expand_scope(&page, &root);
    {
        let mut txn = page.transact_mut();
        let paragraph = root.get(&txn, 0).and_then(|node| node.into_xml_element()).expect("one");
        let words = paragraph.get(&txn, 0).and_then(|node| node.into_xml_text()).expect("text");
        let end = words.len(&txn);
        words.remove_range(&mut txn, end - 4, 4);
    }
    let gone = theirs.undo_stack()[0].deletions().clone();
    theirs.undo_blocking();
    let (client, range) = gone.iter().next().expect("what was deleted");
    let from = format!("{client}:{}", range.iter().next().expect("one run").start);
    copies.insert(&mut page.transact_mut(), from, vec![4.0, 7.0, 0.0]);
    send(&page, &live.doc);
    assert_eq!(text(&live), "Mine. Claude's.\n");
    assert_eq!(live.undo_claude(), Some(true));
    assert_eq!(text(&live), "Mine.\n");
}

#[test]
fn a_suggestion_that_was_decided_on_is_not_undone() {
    for (is_accept, result) in
        [(true, "The bridge is old. Repair it.\n"), (false, "The bridge is old and bad.\n")]
    {
        let (_folder, live) = Folder::with("The bridge is old and bad.\n");
        let by = by_claude("s_1");
        let content = inline_from_markdown("old. Repair it").expect("words");
        let edit = Edit { suggestion: Some(&by), ..Edit::new(origin::TOOL) };
        live.edit_as(edit, |tr| {
            let range = find_quote(&tr.doc, "old and bad")?;
            replace_inline(tr, range, &content, Some(&by))
        })
        .expect("a change that fits");
        assert_eq!(live.meta("claudeUndo"), 1);
        live.edit(origin::PERSON, |tr| Ok(doc_live::settle_all(tr, is_accept, None)?))
            .expect("decided");
        assert_eq!(live.undo_claude(), None);
        assert_eq!(live.meta("claudeUndo"), 0);
        assert_eq!(text(&live), result);
    }
}

#[test]
fn a_continued_change_is_undone_with_the_one_before_it() {
    let (_folder, live) = Folder::with("One.\n");
    change(&live, origin::TOOL, "One.", "Two.", None);
    for (old, new) in [("Two.", "Three."), ("Three.", "Four."), ("Four.", "Five.")] {
        let edit = Edit { run: Some("a"), ..Edit::new(origin::TOOL) };
        live.edit_as(edit, |tr| {
            let range = find_quote(&tr.doc, old)?;
            replace_inline(tr, range, &inline_from_markdown(new)?, None)
        })
        .expect("a change that fits");
    }
    assert_eq!(live.meta("claudeUndo"), 2);
    live.undo_claude();
    assert_eq!(text(&live), "Two.\n");
    live.undo_claude();
    assert_eq!(text(&live), "One.\n");
}

#[test]
fn several_claudes_take_back_only_what_is_their_own() {
    let (_folder, live) = Folder::with("One.\n\nTwo.\n");
    let edit = |old: &str, new: &str, writer, run| {
        let edit = Edit { writer, run: Some(run), ..Edit::new(origin::TOOL) };
        live.edit_as(edit, |tr| {
            let range = find_quote(&tr.doc, old)?;
            replace_inline(tr, range, &inline_from_markdown(new)?, None)
        })
        .expect("a change that fits");
    };
    // Each writes a part, then the other one does.
    edit("One.", "One a.", "a", "1");
    edit("Two.", "Two b.", "b", "2");
    edit("One a.", "One a a.", "a", "1");
    edit("Two b.", "Two b b.", "b", "2");
    edit("Two b b.", "Two b b c.", "b", "3");
    assert_eq!(live.meta("claudeUndo"), 3);
    assert_eq!(live.undo_count(|writer| writer == "a"), 1);

    assert_eq!(live.undo_claude_of(|writer| writer == "a"), Ok(Some(true)));
    assert_eq!(text(&live), "One.\n\nTwo b b c.\n");
    assert_eq!(live.undo_claude_of(|writer| writer == "a"), Ok(None));
    assert!(live.redo_claude());
    assert_eq!(text(&live), "One a a.\n\nTwo b b c.\n");
    assert!(!live.redo_claude());

    // The button on the page takes back the last of all, whoever made it.
    for left in ["One.\n\nTwo b b c.\n", "One.\n\nTwo b b.\n", "One.\n\nTwo.\n"] {
        assert_eq!(live.undo_claude(), Some(true));
        assert_eq!(text(&live), left);
    }
    assert_eq!(live.undo_claude(), None);

    // Nobody takes back words of others inside its own.
    edit("One.", "One a.", "a", "4");
    edit("One a.", "One a, b.", "b", "5");
    assert_eq!(live.undo_claude_of(|writer| writer == "a"), Err(doc_live::Shared));
    assert_eq!(text(&live), "One a, b.\n\nTwo.\n");
    assert_eq!(live.undo_claude_of(|writer| writer == "b"), Ok(Some(true)));
    assert_eq!(live.undo_claude_of(|writer| writer == "a"), Ok(Some(true)));
    assert_eq!(text(&live), "One.\n\nTwo.\n");
}

#[test]
fn an_earlier_version_keeps_comments_and_the_review_state() {
    let (_folder, live) = Folder::with("---\nstatus: approved\n---\n\nAlpha beta gamma. New.\n");
    live.set_thread("c_1", &thread(&[comment("c_1", "c_1", 1)]), origin::PERSON);
    change(&live, origin::TOOL, "New.", "Newer.", None);
    live.replace_all("---\nstatus: draft\n---\n\nAlpha beta gamma.\n", &[], None)
        .expect("replaced");
    assert_eq!(text(&live), "---\nstatus: approved\n---\n\nAlpha beta gamma.\n");
    assert_eq!(commented(&live), "beta");
    assert_eq!(live.undo_claude(), None);
}

#[test]
fn a_page_changes_the_same_document() {
    let (folder, live) = Folder::with("Hello.\n");
    let page = Doc::new();
    let root = page.get_or_insert_xml_fragment("default");
    let load = |to: &Doc, from: &Doc| {
        let state = from.transact().encode_state_as_update_v1(&StateVector::default());
        let update = Update::decode_v1(&state).expect("an update");
        to.transact_mut_with("page").apply_update(update).expect("applied");
    };
    load(&page, &live.doc);
    {
        let mut txn = page.transact_mut();
        let paragraph = root.get(&txn, 0).and_then(|node| node.into_xml_element()).expect("one");
        let words = paragraph.get(&txn, 0).and_then(|node| node.into_xml_text()).expect("text");
        assert_eq!(words.get_string(&txn), "Hello.");
        words.insert(&mut txn, 6, " World.");
    }
    load(&live.doc, &page);
    save(&live);
    assert_eq!(folder.read("a.md"), "Hello. World.\n");
}

#[test]
fn a_place_in_the_text_stays_there() {
    let (_folder, live) = Folder::with("# é 😀 Title\n\n- One\n  - Two\n\n---\n\nEnd.\n");
    live.edit(origin::PERSON, |tr| {
        let end = tr.doc.content().size();
        Ok(tr.insert(end, doc_model::Node::empty_paragraph().into())?)
    })
    .expect("a change that fits");
    let doc = live.node().expect("a document");
    let size = doc.content().size();
    let inside_the_emoji = 4;
    for at in (0..=size).filter(|at| *at != inside_the_emoji) {
        let cursor = live.cursor(at, size).expect("a cursor");
        assert_eq!(live.selection(&cursor), Some((at, size)));
    }

    let two = find_quote(&doc, "Two").expect("the text");
    let cursor = live.cursor(two.from, two.to).expect("a cursor");
    let looked_for =
        live.cursor_of(|doc| find_quote(doc, "Two").ok().map(|two| (two.from, two.to)));
    assert_eq!(looked_for.as_ref(), Some(&cursor));
    change(&live, origin::PERSON, "Title", "A longer title", None);
    let doc = live.node().expect("a document");
    let (from, to) = live.selection(&cursor).expect("a selection");
    assert_eq!(doc.text_between(from, to, "", ""), "Two");
    live.replace_all("Other.\n", &[], None).expect("replaced");
    assert_eq!(live.selection(&json!({ "anchor": 1 })), None);
}

#[test]
fn a_paragraph_that_was_moved_keeps_its_suggestion() {
    let (folder, live) = Folder::with("One.\n\nMeet on Monday.\n\nTwo.\n\nThree.\n");
    change(&live, origin::TOOL, "Monday", "Tuesday", Some(&by_claude("s_1")));
    save(&live);
    let moved = "One.\n\nTwo.\n\nThree.\n\nMeet on Monday.\n";
    folder.write("a.md", moved);
    live.merge_from_disk().expect("merged");
    assert_eq!(text(&live), moved);
    assert_eq!(accepted(&live), moved.replace("Monday", "Tuesday"));
}

#[test]
fn a_change_in_code_or_in_the_columns_of_a_table_is_proposed_whole() {
    for (file, new) in [
        ("```js\nlet a = 18;\n```\n", "```js\nlet a = 21;\nlet b = 2;\n```\n"),
        ("| A | B |\n| - | - |\n| 1 | 2 |\n", "| A | B | C |\n| - | - | - |\n| 1 | 3 | 4 |\n"),
    ] {
        for is_accept in [true, false] {
            let (_folder, live) = Folder::with(file);
            let blocks = blocks_from_markdown(new, None).expect("blocks");
            live.edit(origin::TOOL, |tr| {
                let range = Range { from: 0, to: tr.doc.content().size() };
                replace_blocks(tr, range, blocks.nodes(), Some(&by_claude("s_1")))
            })
            .expect("a change that fits");
            assert_eq!(text(&live), file);
            live.edit(origin::PERSON, |tr| Ok(doc_live::settle_all(tr, is_accept, None)?))
                .expect("decided");
            assert_eq!(text(&live), if is_accept { new } else { file });
        }
    }
}

/// Put a paragraph in place of everything.
fn say(live: &Live, words: &str, suggestion: Option<&Suggestion>) {
    let edit = Edit { suggestion, ..Edit::new(origin::TOOL) };
    let new = blocks_from_markdown(words, None).expect("blocks");
    let change = |tr: &mut Transform| {
        let size = tr.doc.content().size();
        Ok(tr.replace_with(0, size, new)?)
    };
    live.edit_as(edit, change).expect("a change");
}

#[test]
fn a_draft_is_claudes_until_somebody_else_has_a_part_in_it() {
    let is_own = |live: &Live| live.is_claudes_draft().expect("a document");
    let (_folder, live) = Folder::with("");
    say(&live, "One.", None);
    say(&live, "Two.", None);
    assert!(is_own(&live));
    live.undo_claude();
    assert!(is_own(&live) && live.redo_claude() && is_own(&live));
    live.end_draft();
    assert!(!is_own(&live));
    say(&live, "Three.", None);
    assert!(!is_own(&live));

    // A title is nothing to protect, and a request for the draft is not about it.
    let (_folder, live) = Folder::with("# Theirs\n");
    let said = |id: &str| json!({ "id": id, "author": { "kind": "person", "name": "Ana" } });
    let thread = |ids: &[&str]| {
        let comments: Vec<_> = ids.iter().map(|id| said(id)).collect();
        live.set_thread("t", &json!({ "id": "t", "comments": comments }), origin::PERSON);
    };
    thread(&["asked"]);
    assert!(!is_own(&live));
    live.begin_draft().unwrap();
    say(&live, "One.", None);
    assert!(is_own(&live));
    thread(&["asked", "about it"]);
    assert!(!is_own(&live));

    // What a colleague proposed in Word comes in as a change of Claude's.
    let (_folder, live) = Folder::with("");
    say(&live, "One.", None);
    let author = Author { kind: doc_live::AuthorKind::Person, name: "Ana".into() };
    let by = Suggestion { id: "s_1".into(), author, reason: "".into(), created_at: "".into() };
    say(&live, "Ana's.", Some(&by));
    assert!(!is_own(&live));

    // A person's words that Claude took out and that came back are still the person's.
    let (_folder, live) = Folder::with("Theirs.\n");
    say(&live, "", None);
    live.undo_claude();
    assert!(live.markdown(Original).unwrap().contains("Theirs") && !is_own(&live));
}
