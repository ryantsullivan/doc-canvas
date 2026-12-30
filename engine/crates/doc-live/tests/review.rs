//! What must hold whatever the TypeScript version does. `pnpm engine:parity` compares the two.

use doc_live::{
    Author, AuthorKind, Comment, CommentStatus, Restored, Suggestion, Thread, extract_suggestions,
    find_quote, inline_from_markdown, list_suggestions, needs_claude, new_block_id, new_id,
    replace_inline, restore, settle_all, to_original,
};
use doc_markdown::{Suggestions, parse, serialize};
use doc_model::{Node, Transform};
use serde_json::json;

fn read(markdown: &str) -> Node {
    Node::from_json(&parse(markdown).expect("a file that can be read").doc).expect("a document")
}

fn write(doc: &Node, suggestions: Suggestions) -> String {
    serialize(&doc.to_json().content, None, suggestions)
}

fn by_claude() -> Suggestion {
    Suggestion {
        id: "s_1".into(),
        author: Author::claude(),
        reason: "Clearer".into(),
        created_at: "2026-12-22T10:00:00.000Z".into(),
    }
}

/// A document in which Claude suggests to write one thing for another.
fn suggested(markdown: &str, quote: &str, new: &str) -> Node {
    let mut tr = Transform::new(read(markdown));
    let range = find_quote(&tr.doc, quote).expect("the quote is there");
    let content = inline_from_markdown(new).expect("Markdown");
    replace_inline(&mut tr, range, &content, Some(&by_claude())).expect("a change that fits");
    tr.doc
}

fn reloaded(doc: &Node) -> Restored {
    let files = extract_suggestions(doc, |_, _| by_claude()).expect("side files");
    let text = serde_json::to_string(&files).expect("JSON");
    let files: Vec<_> = serde_json::from_str(&text).expect("the same files");
    let original = to_original(doc).expect("the original").doc;
    restore(&original, &files, []).expect("a document")
}

#[test]
fn a_suggestion_can_be_accepted_or_rejected() {
    let doc = suggested("The **quick** fox.\n", "The **quick** fox", "The *slow* fox");
    assert_eq!(write(&doc, Suggestions::Original), "The **quick** fox.\n");
    assert_eq!(write(&doc, Suggestions::Accepted), "The *slow* fox.\n");
    for (accept, text) in [(true, "The *slow* fox.\n"), (false, "The **quick** fox.\n")] {
        let mut tr = Transform::new(doc.clone());
        settle_all(&mut tr, accept, None).expect("a change that fits");
        assert_eq!(write(&tr.doc, Suggestions::Original), text);
    }
}

#[test]
fn a_suggestion_in_parts_shows_that_words_were_left_out() {
    let mut tr = Transform::new(read("The quick brown fox jumps over the lazy dog.\n"));
    for (old, new) in [("quick", "slow"), ("lazy", "busy")] {
        let range = find_quote(&tr.doc, old).expect("the quote is there");
        let content = inline_from_markdown(new).expect("Markdown");
        replace_inline(&mut tr, range, &content, Some(&by_claude())).expect("a change that fits");
    }
    let list = list_suggestions(&tr.doc);
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].inserted, "slow … busy");
    assert_eq!(list[0].deleted, "quick … lazy");
}

#[test]
fn a_suggestion_comes_back_from_its_side_file() {
    for (quote, new) in
        [("quick", "slow 😀"), ("quick", ""), ("quick", "quick  brown"), ("zero", " ")]
    {
        let text = format!("{} The quick fox. zero\n\nAnother block.\n", "😀".repeat(30));
        let doc = suggested(&text, quote, new);
        let Restored { doc: back, lost_suggestions, .. } = reloaded(&doc);
        assert_eq!(lost_suggestions, Vec::<String>::new());
        assert_eq!(back, doc, "{quote} to {new:?}");
    }
}

#[test]
fn a_thread_waits_for_claude_when_a_person_asked_last() {
    let comment = |kind: AuthorKind, body: &str| Comment {
        id: "c_1".into(),
        thread_id: "c_1".into(),
        author: Author { kind, name: "Ana".into() },
        body: body.into(),
        created_at: String::new(),
        edited_at: None,
        anchor: None,
        status: None,
        to_claude: None,
    };
    let person = |body| comment(AuthorKind::Person, body);
    let claude = || comment(AuthorKind::Claude, "Done.");
    let waits = |status, comments| {
        needs_claude(&Thread { id: "c_1".into(), anchor: Default::default(), status, comments })
    };
    let open = CommentStatus::Open;
    assert!(waits(open, vec![person("@Claude, is this right?")]));
    assert!(waits(open, vec![person("(@claude) see this"), person("And this.")]));
    assert!(waits(open, vec![person("Hello."), claude(), person("Thanks, and this?")]));
    let marked = Comment { to_claude: Some(true), ..person("Shorter") };
    assert!(waits(open, vec![marked]));
    assert!(!waits(open, vec![person("Is this right?")]));
    assert!(!waits(open, vec![person("Write to me@claude.example, é@claudette.")]));
    assert!(waits(open, vec![person("So, @AI? Ask @ai.")]));
    assert!(waits(open, vec![person("me@ai.test, and (@ai)")]));
    let alike = "me@ai.example, @ai.example, @ai/kit, @ai-kit, @aim, @claude/x, é@ai";
    assert!(!waits(open, vec![person(alike)]));
    assert!(!waits(open, vec![person("@claude?"), claude()]));
    assert!(!waits(open, vec![person("@claude?"), person("  ")]));
    assert!(!waits(CommentStatus::Resolved, vec![person("@claude?")]));
    assert!(!waits(open, Vec::new()));
}

#[test]
fn ids_have_their_shape() {
    let is_id = |id: &str, prefix: &str, size: usize| {
        id.len() == size
            && id.strip_prefix(prefix).is_some_and(|rest| {
                rest.chars().all(|char| char.is_ascii_digit() || char.is_ascii_lowercase())
            })
    };
    assert!(is_id(&new_block_id(), "b", 9));
    let id = new_id('s');
    assert!(is_id(&id, "s_", 17), "{id}");
}

#[test]
fn a_suggestion_in_a_list_item_without_a_paragraph_is_settled() {
    // Clearing the first block gives the item the paragraph it lacks, which moves what comes after.
    let by = by_claude();
    let suggestion = json!({ "id": by.id, "kind": "insert", "author": "claude" });
    let rule = json!({ "type": "horizontalRule", "attrs": { "suggestion": suggestion } });
    let text = json!({ "type": "paragraph", "content": [{ "type": "text", "text": "One" }] });
    let item = json!({ "type": "listItem", "content": [rule] });
    let list = json!({ "type": "bulletList", "content": [item] });
    let doc = json!({ "type": "doc", "content": [text, list, text, rule] });
    let doc = Node::from_json(&serde_json::from_value(doc).expect("JSON")).expect("a document");
    let settled = |accept| {
        let mut tr = Transform::new(doc.clone());
        settle_all(&mut tr, accept, None).expect("a settled document");
        tr.doc
    };
    assert_eq!(settled(true).children()[3].name(), "horizontalRule");
    assert_eq!(write(&settled(false), Suggestions::Original), "One\n\nOne\n");
}

#[test]
fn a_quote_loses_the_longest_emphasis_first() {
    let doc = read("\\_\\_{a\n");
    assert!(find_quote(&doc, "___{_").is_ok());
}
