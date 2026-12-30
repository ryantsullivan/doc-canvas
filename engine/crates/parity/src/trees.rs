//! The shared tree of a document: what is read from it, and what becomes of it when it is changed
//! into other documents, while someone else changes it too.

use doc_live::Tree as Shared;
use doc_markdown::Node;
use serde::Deserialize;
use serde_json::{Value, json};
use yrs::undo::{Options, UndoManager};
use yrs::updates::decoder::Decode;
use yrs::{Doc, ReadTxn, StateVector, Transact, Update, XmlFragmentRef};

/// Ours, between those of the writers in the request.
const CLIENT: u64 = 5;

#[derive(Deserialize)]
pub struct Tree {
    /// How it starts, as a Yjs update.
    start: Vec<u8>,
    steps: Vec<Step>,
    /// What someone else did meanwhile.
    other: Vec<u8>,
}

#[derive(Deserialize)]
struct Step {
    doc: Node,
    /// By Claude, who can undo it.
    is_undoable: bool,
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn read(doc: &Doc, root: &XmlFragmentRef) -> Result<Value> {
    let tree = Shared::read(&doc.transact(), root)?;
    if tree.is_broken {
        Shared::repair(&mut doc.transact_mut(), root);
        let repaired = Shared::read(&doc.transact(), root)?;
        if repaired.doc != tree.doc {
            return Err("the repaired tree reads as something else".into());
        }
    }
    Ok(json!(tree.doc.to_json()))
}

impl Tree {
    pub fn answer(&self) -> Result<Value> {
        let doc = Doc::with_client_id(CLIENT);
        let root = doc.get_or_insert_xml_fragment("content");
        let apply = |update: &[u8]| -> Result<()> {
            Ok(doc.transact_mut().apply_update(Update::decode_v1(update)?)?)
        };
        apply(&self.start)?;
        let options = Options { capture_timeout_millis: 0, ..Options::<()>::default() };
        let mut undo: UndoManager<()> = UndoManager::with_options(options);
        undo.expand_scope(&doc, &root);
        undo.include_origin("claude");
        let mut docs = vec![read(&doc, &root)?];
        for step in &self.steps {
            let new = doc_model::Node::from_json(&step.doc)?;
            let by = if step.is_undoable { "claude" } else { "person" };
            Shared::write(&mut doc.transact_mut_with(by), &root, &new);
            docs.push(read(&doc, &root)?);
        }
        let state = || doc.transact().encode_state_as_update_v1(&StateVector::default());
        let written = state();
        apply(&self.other)?;
        docs.push(read(&doc, &root)?);
        while undo.undo_blocking() {
            docs.push(read(&doc, &root)?);
        }
        Ok(json!({ "docs": docs, "written": written }))
    }
}
