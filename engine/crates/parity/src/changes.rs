//! Changes to a live document, one after the other.

use doc_live::{Author, AuthorKind, Error, Range, Result, Suggestion};
use doc_markdown as json;
use doc_model::{Fragment, Mark, Node, Slice, Transform};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSlice {
    content: Vec<json::Node>,
    open_start: usize,
    open_end: usize,
}

#[derive(Deserialize)]
#[serde(tag = "change", rename_all = "camelCase")]
pub enum Change {
    Replace { from: usize, to: usize, slice: OpenSlice },
    Attr { at: usize, name: String, value: Value },
    AddMark { from: usize, to: usize, mark: json::Mark },
    RemoveMark { from: usize, to: usize, name: String },
    Suggest { from: usize, to: usize, nodes: Vec<json::Node>, by: Suggestion },
    SuggestBlocks { at: usize, nodes: Vec<json::Node>, by: Suggestion },
    SuggestDelete { from: usize, to: usize, by: Suggestion },
    Settle { id: String, accept: bool },
    SettleAll { author: Option<String>, accept: bool },
    BlockIds,
    Quote { quote: String, markdown: String, by: Option<Suggestion> },
    Blocks { ids: Vec<String>, markdown: String, by: Option<Suggestion> },
}

fn fragment(nodes: &[json::Node]) -> Result<Fragment> {
    let nodes = nodes.iter().map(Node::from_json).collect::<doc_model::Result<_>>()?;
    Ok(Fragment::from_nodes(nodes))
}

/// Gives how many changes it took, when that is known.
fn make(tr: &mut Transform, change: &Change) -> Result<Option<usize>> {
    match change {
        Change::Replace { from, to, slice } => {
            let content = fragment(&slice.content)?;
            let (open_start, open_end) = (slice.open_start, slice.open_end);
            tr.replace(*from, *to, Slice { content, open_start, open_end })?;
        }
        Change::Attr { at, name, value } => {
            let Some(attrs) = tr.doc.node_at(*at).map(|node| node.attrs().clone()) else {
                return Ok(None);
            };
            tr.set_attrs(*at, attrs.with(name, value.clone()))?;
        }
        Change::AddMark { from, to, mark } => {
            tr.add_mark(*from, *to, &Mark::new(&mark.kind, mark.attrs.as_ref())?)?;
        }
        Change::RemoveMark { from, to, name } => {
            tr.remove_marks(*from, *to, |mark| mark.name() == name)?;
        }
        Change::Suggest { from, to, nodes, by } => {
            doc_live::suggest_replace(tr, *from, *to, &fragment(nodes)?, by)?;
        }
        Change::SuggestBlocks { at, nodes, by } => {
            doc_live::suggest_insert_blocks(tr, *at, &fragment(nodes)?, by)?;
        }
        Change::SuggestDelete { from, to, by } => doc_live::suggest_delete(tr, *from, *to, by)?,
        Change::Settle { id, accept: true } => doc_live::accept_suggestion(tr, id)?,
        Change::Settle { id, accept: false } => doc_live::reject_suggestion(tr, id)?,
        Change::SettleAll { author, accept } => {
            doc_live::settle_all(tr, *accept, author.as_deref())?;
        }
        Change::BlockIds => {
            doc_live::assign_block_ids(tr)?;
        }
        Change::Quote { quote, markdown, by } => {
            let range = doc_live::find_quote(&tr.doc, quote)?;
            let content = doc_live::inline_for(&tr.doc, range, markdown)?;
            let change = |tr: &mut Transform, range| {
                doc_live::replace_inline(tr, range, &content, by.as_ref())
            };
            return Ok(Some(match doc_live::revisable(&tr.doc, range)? {
                Some(revised) => revised.replace(tr, change)?,
                None => change(tr, range)?,
            }));
        }
        Change::Blocks { ids, markdown, by } => {
            let (range, _) = doc_live::find_blocks(&tr.doc, ids)?;
            let container = tr.doc.resolve(range.from)?.parent().name();
            let blocks = doc_live::blocks_from_markdown(markdown, Some(container))?;
            return Ok(Some(doc_live::replace_blocks(tr, range, blocks.nodes(), by.as_ref())?));
        }
    }
    Ok(None)
}

/// New block ids are random: what counts is which blocks have one.
fn with_known_ids(mut node: json::Node, known: &HashSet<String>) -> json::Node {
    if let Some(id) = node.attrs.as_mut().and_then(|attrs| attrs.get_mut("bid"))
        && id.as_str().is_some_and(|id| !known.contains(id))
    {
        *id = "new".into();
    }
    let children = node.content.into_iter().map(|child| with_known_ids(child, known));
    node.content = children.collect();
    node
}

/// The suggestions in a document. The page lists them too.
fn list(doc: &Node) -> Vec<Value> {
    let list = doc_live::list_suggestions(doc).into_iter().map(|s| {
        json!({
            "id": s.id, "author": s.author, "reason": s.reason, "inserted": s.inserted,
            "deleted": s.deleted, "from": s.from, "to": s.to,
        })
    });
    list.collect()
}

/// What the side files would have, and the document that they give back.
fn review(doc: &Node, ids: &HashSet<String>) -> Result<Value> {
    let files = doc_live::extract_suggestions(doc, |id, attrs| {
        let text =
            |name: &str| attrs.get(name).map_or("undefined", |v| v.as_str().unwrap_or("null"));
        Suggestion {
            id: id.into(),
            author: Author { kind: AuthorKind::Person, name: text("author").into() },
            reason: text("reason").into(),
            created_at: text("createdAt").into(),
        }
    })?;
    let threads = doc_live::comment_anchors(doc)?;
    let original = doc_live::to_original(doc)?.doc;
    let by_id = threads.iter().map(|(id, anchor)| (id.as_str(), anchor));
    let back = doc_live::restore(&original, &files, by_id)?;
    let mut previews = Vec::new();
    doc.visit(|visit| {
        previews.push(doc_live::atom_preview(visit.node));
        true
    });
    previews.retain(|preview| !preview.is_empty());
    let threads = threads.iter().map(|(id, anchor)| json!({ "id": id, "anchor": anchor }));
    Ok(json!({
        "files": files,
        "threads": threads.collect::<Vec<_>>(),
        "back": {
            "doc": with_known_ids(back.doc.to_json(), ids),
            "lostSuggestions": back.lost_suggestions,
            "lostThreads": back.lost_threads,
        },
        "previews": previews,
    }))
}

/// What is between two positions, in the ways that it is read.
fn part(doc: &Node, from: usize, to: usize) -> Result<Value> {
    let slice = doc.slice(from, to)?;
    let content: Vec<_> = slice.content.nodes().iter().map(Node::to_json).collect();
    let (start, end) = (doc.resolve(from)?, doc.resolve(to)?);
    let nodes = (0..=start.depth())
        .map(|depth| json!([start.before(depth), start.after(depth), start.index(depth)]));
    Ok(json!({
        "slice": [content, slice.open_start, slice.open_end],
        "text": doc.text_between(from, to, "\n", "*"),
        "around": nodes.collect::<Vec<_>>(),
        "shared": start.shared_depth(to),
        "sameParent": start.has_same_parent(&end),
        "anchor": doc_live::anchor_of(doc, Range { from, to }).ok(),
    }))
}

pub fn answer(doc: &json::Node, changes: &[Change], parts: &[(usize, usize)]) -> Result<Value> {
    let doc = Node::from_json(doc)?;
    let parts = parts.iter().map(|(from, to)| part(&doc, *from, *to));
    let parts = parts.collect::<Result<Vec<_>>>()?;
    let valid = doc.is_valid();
    let size = doc.content().size();
    let mut ids = HashSet::new();
    doc.visit(|visit| {
        ids.insert(visit.node.attrs().text("bid").to_owned());
        true
    });
    let mut tr = Transform::new(doc);
    let mut docs = Vec::new();
    for change in changes {
        match make(&mut tr, change) {
            Ok(count) => {
                let doc = with_known_ids(tr.doc.to_json(), &ids);
                docs.push(json!([doc, tr.doc.is_valid(), count]));
            }
            Err(error) => {
                docs.push(match error {
                    Error::Call(message) => message.into(),
                    _ => Value::Null,
                });
                break;
            }
        }
    }
    let back = tr.mapping.inverted();
    let ends = |size, map: &doc_model::Mapping| {
        (0..=size).map(|at| [map.before(at), map.after(at)]).collect::<Vec<_>>()
    };
    Ok(json!({
        "valid": valid,
        "parts": parts,
        "docs": docs,
        "forth": ends(size, &tr.mapping),
        "back": ends(tr.doc.content().size(), &back),
        "list": list(&tr.doc),
        "review": review(&tr.doc, &ids).unwrap_or_default(),
    }))
}
