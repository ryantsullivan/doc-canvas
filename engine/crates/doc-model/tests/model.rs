//! What must hold whatever ProseMirror does. `pnpm engine:parity` compares the two.

use doc_markdown::parse;
use doc_model::{Fragment, Node, Slice, Transform};

fn read(markdown: &str) -> Node {
    Node::from_json(&parse(markdown).expect("a file that can be read").doc).expect("a document")
}

#[test]
fn a_change_shares_what_stays_the_same() {
    let doc = read("One\n\nTwo\n\nThree\n");
    let mut tr = Transform::new(doc.clone());
    tr.delete(6, 7).expect("a change that fits");
    assert_eq!(tr.doc.all_text(), "OnewoThree");
    assert!(tr.doc.children()[0].is(&doc.children()[0]));
    assert!(tr.doc.children()[2].is(&doc.children()[2]));
}

#[test]
fn positions_outside_of_the_document_are_errors() {
    let doc = read("One\n");
    let size = doc.content().size();
    let mut tr = Transform::new(doc);
    let text = || Slice::from(Fragment::from(Node::from_text("x", Vec::new())));
    assert!(tr.replace(size + 1, size + 1, text()).is_err());
    assert!(tr.replace(0, size + 9, text()).is_err());
    assert!(tr.replace(3, 2, text()).is_err());
    assert!(tr.doc.slice(0, size + 1).is_err());
    assert!(tr.doc.node_at(size + 1).is_none());
    assert_eq!(tr.doc, read("One\n"));
}

#[test]
fn half_a_character_is_never_cut() {
    let doc = read("a😀b\n");
    for at in 1..=5 {
        let mut tr = Transform::new(doc.clone());
        tr.delete(at, 5).expect("a change that fits");
        assert!("a😀b".starts_with(&tr.doc.all_text()), "{}", tr.doc.all_text());
    }
}
