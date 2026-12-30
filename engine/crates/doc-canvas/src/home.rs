//! What the home page does with whole documents: it lists them with the beginning of each, copies one,
//! and deletes one so that it can come back.

use crate::docs::{Docs, title};
use crate::words::words_in;
use crate::workspace::{Workspace, read, read_document};
use canvas_engine::docs::{DocStore, StillOpen};
use doc_live::{ReviewState, has_conflicts, with_ours};
use doc_markdown::{Node, Suggestions, parse};
use serde::Serialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::{fs, io};

/// How many documents get the beginning of their text, for a picture.
const WITH_START: usize = 200;
/// How long that is, as JavaScript counts it.
const START: usize = 2000;

/// A document as the home page shows it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeDoc {
    path: String,
    title: String,
    review_state: String,
    updated_at: String,
    words: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    start: Option<String>,
    /// Why it cannot be opened, and what to say to Claude about that.
    #[serde(flatten)]
    problem: Option<Problem>,
}

#[derive(Debug, Serialize)]
pub struct Problem {
    pub problem: &'static str,
    ask: String,
}

/// Why something was not done.
#[derive(Debug)]
pub enum Refused {
    /// In a sentence for the person.
    Because(String),
    Failed(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for Refused {
    fn from(error: E) -> Self {
        Self::Failed(error.into())
    }
}

fn because<T>(sentence: impl Into<String>) -> Result<T, Refused> {
    Err(Refused::Because(sentence.into()))
}

const GONE: &str = "This document is not there any more.";

/// Every document, the last changed first. One that cannot be read says why.
pub fn list(docs: &Docs) -> Vec<HomeDoc> {
    let mut list: Vec<_> =
        docs.workspace.documents().iter().map(|path| home_doc(docs, path)).collect();
    list.sort_by(|(a, _), (b, _)| b.updated_at.cmp(&a.updated_at));
    let with_start = list.into_iter().enumerate().map(|(index, (mut doc, text))| {
        doc.start = (index < WITH_START && doc.problem.is_none()).then(|| start_of(&text).into());
        doc
    });
    with_start.collect()
}

fn home_doc(docs: &Docs, path: &str) -> (HomeDoc, String) {
    let file = docs.workspace.root().join(path);
    let live = docs.get(path);
    let text = match text_of(docs, path) {
        Ok(text) => Ok(with_ours(&text.unwrap_or_default())),
        Err(error) => Err(why_not(path, &error)),
    };
    let state = match &live {
        Some(live) => live.review_state().name().to_owned(),
        None => {
            let review = read(&docs.workspace.side_folder(path).join("review.json"));
            let review = review.ok().flatten().unwrap_or_default();
            let review: Value = serde_json::from_str(&review).unwrap_or_default();
            review["state"].as_str().unwrap_or(ReviewState::Draft.name()).to_owned()
        }
    };
    let (text, problem) = match text {
        Ok(text) => (text, None),
        Err(problem) => (String::new(), Some(problem)),
    };
    let doc = HomeDoc {
        path: path.into(),
        title: title(&text, path),
        review_state: if problem.is_some() { ReviewState::Draft.name().into() } else { state },
        updated_at: crate::docs::changed(&file),
        words: parse(&text).map_or(0, |parsed| words_in(&plain_text(&parsed.doc))),
        start: None,
        problem,
    };
    (doc, text)
}

/// The text of a document as its file has it, or will have it after the next save.
fn text_of(docs: &Docs, path: &str) -> io::Result<Option<String>> {
    match docs.get(path).filter(|live| !live.has_conflict()) {
        Some(live) => live.markdown(Suggestions::Original).map(Some).map_err(io::Error::other),
        None => read_document(&docs.workspace.root().join(path)),
    }
}

/// Why a document cannot be opened, or `None` when it can.
pub fn problem_of(docs: &Docs, path: &str) -> Option<Problem> {
    if docs.get(path).is_some() {
        return None;
    }
    let read = read_document(&docs.workspace.root().join(path));
    read.err().map(|error| why_not(path, &error))
}

fn why_not(path: &str, error: &io::Error) -> Problem {
    if error.kind() == io::ErrorKind::InvalidData {
        return Problem {
            problem: "It is not saved as UTF-8 text, and opening it could damage it.",
            ask: format!(
                "Please convert `{path}` to UTF-8 text without changing its words, so that doc-canvas can open it."
            ),
        };
    }
    Problem {
        problem: "The canvas may not read its file.",
        ask: format!(
            "doc-canvas cannot read `{path}`. Please find out why, and tell me how to fix it."
        ),
    }
}

/// The words of a document, each block on a line of its own.
pub fn plain_text(node: &Node) -> String {
    if node.kind == "text" {
        return node.text.clone().unwrap_or_default();
    }
    node.content.iter().map(plain_text).collect::<String>() + "\n"
}

/// The beginning of a document: whole blocks, unless the first is too long.
fn start_of(text: &str) -> &str {
    if doc_model::text::units(text) <= START {
        return text;
    }
    let start = &text[..doc_model::text::byte(text, START)];
    match start.rfind("\n\n") {
        Some(end) if end > 0 => &start[..end],
        _ => start,
    }
}

/// Copy a document beside itself, with its diagrams and pictures. Gives the path of the copy.
pub fn copy(docs: &Docs, path: &str) -> Result<String, Refused> {
    let workspace = &docs.workspace;
    workspace.resolve_real(path)?;
    let Some(text) = text_of(docs, path)? else { return because(GONE) };
    if has_conflicts(&text) {
        return because("This document has a git conflict. Open it and choose what stays first.");
    }
    let (stem, ending) = path.rsplit_once('.').unwrap_or((path, "md"));
    let from = workspace.side_folder(path);
    let mut number = 1;
    loop {
        let more = if number > 1 { format!("-{number}") } else { String::new() };
        number += 1;
        let to = format!("{stem}-copy{more}.{ending}");
        let side = workspace.side_folder(&to);
        let file = workspace.resolve_real(&to)?;
        if file.symlink_metadata().is_ok() || side.exists() {
            continue;
        }
        let text = move_links(&text, &name_of(&from), &name_of(&side));
        // The file last: a document is there only once all that it shows is.
        let made = ["diagrams", "assets"]
            .iter()
            .try_for_each(|folder| copy_folder(&from.join(folder), &side.join(folder)))
            .and_then(|()| docs.create(&to, &text));
        if !matches!(made, Ok(true)) {
            let _ = fs::remove_dir_all(&side);
        }
        if made? {
            return Ok(to);
        }
    }
}

fn name_of(folder: &Path) -> String {
    folder.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    if !from.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let place = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_folder(&entry.path(), &place)?;
        } else {
            fs::copy(entry.path(), place)?;
        }
    }
    Ok(())
}

/// The addresses in a document's own folder of side files, in the folder of its copy.
fn move_links(text: &str, from: &str, to: &str) -> String {
    let mut text = text.to_owned();
    let encoded = (encode(from), encode(to));
    for (from, to) in [(from, to), (&encoded.0, &encoded.1)] {
        for before in ["(", "<", "\"", "'", "]: "] {
            for here in ["", "./"] {
                text = text
                    .replace(&format!("{before}{here}{from}/"), &format!("{before}{here}{to}/"));
            }
        }
        if encoded.0 == from {
            break;
        }
    }
    text
}

/// As `encodeURI` does.
fn encode(name: &str) -> String {
    let is_plain =
        |byte: u8| byte.is_ascii_alphanumeric() || b"-_.!~*'();/?:@&=+$,#".contains(&byte);
    let encoded = name.bytes().map(|byte| match is_plain(byte) {
        true => char::from(byte).to_string(),
        false => format!("%{byte:02X}"),
    });
    encoded.collect()
}

const PLACE: &str = "doc.json";
/// How many deleted documents are listed.
const MOST_DELETED: usize = 100;

/// A deleted document that can be put back.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedDoc {
    id: String,
    path: String,
    title: String,
    deleted_at: String,
}

/// The documents that can be put back, the last deleted first.
pub fn list_deleted(docs: &Docs) -> Vec<DeletedDoc> {
    let folders = fs::read_dir(deleted(&docs.workspace)).into_iter().flatten().flatten();
    let mut list: Vec<_> = folders
        .filter_map(|folder| {
            let place = folder.path().join(PLACE);
            let about: Value = serde_json::from_slice(&fs::read(&place).ok()?).ok()?;
            let path = about["path"].as_str()?.to_owned();
            Some(DeletedDoc {
                id: folder.file_name().into_string().ok()?,
                title: about["title"].as_str().map_or_else(|| title("", &path), Into::into),
                path,
                deleted_at: crate::docs::changed(&place),
            })
        })
        .collect();
    list.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    list.truncate(MOST_DELETED);
    list
}

fn deleted(workspace: &Workspace) -> PathBuf {
    workspace.state_dir().join("deleted")
}

/// Move a document and its side files out of the way. Gives the id that brings them back.
pub async fn delete(docs: &Docs, store: &Arc<DocStore>, path: &str) -> Result<String, Refused> {
    let file = docs.workspace.resolve_real(path)?;
    if !file.exists() {
        return because(GONE);
    }
    let title = home_doc(docs, path).0.title;
    let deleted = deleted(&docs.workspace);
    let id = match store.take_away(&canvas_engine::doc_key(crate::KIND, path), &deleted).await {
        Ok(id) => id,
        Err(error) if error.is::<StillOpen>() => {
            return because(
                "This document is open in another tab or window. Close it there, and then delete it.",
            );
        }
        Err(error) => return Err(error.into()),
    };
    docs.forget(path);
    let folder = deleted.join(&id);
    let side = docs.workspace.side_folder(path);
    // The engine takes what it watches. The rest is here still, such as suggestions and pictures.
    let rest = fs::write(folder.join(PLACE), json!({ "path": path, "title": title }).to_string())
        .and_then(|()| if side.exists() { fs::rename(side, folder.join("side")) } else { Ok(()) });
    if let Err(error) = rest {
        store.put_back(&id, &deleted).await?;
        return Err(error.into());
    }
    Ok(id)
}

/// Bring back what [`delete`] moved, unless something else has taken its place.
pub async fn undelete(docs: &Docs, store: &Arc<DocStore>, id: &str) -> Result<(), Refused> {
    let deleted = deleted(&docs.workspace);
    let folder = deleted.join(id);
    let is_id = !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_alphanumeric());
    let place = is_id.then(|| fs::read(folder.join(PLACE)).ok()).flatten();
    let place: Option<Value> = place.and_then(|place| serde_json::from_slice(&place).ok());
    let Some(path) = place.as_ref().and_then(|place| place["path"].as_str()) else {
        return because("This document cannot be brought back any more.");
    };
    let file = docs.workspace.resolve_real(&docs.workspace.document(path)?)?;
    let (kept, side) = (folder.join("side"), docs.workspace.side_folder(path));
    let has_side = kept.exists();
    if file.symlink_metadata().is_ok() || side.exists() {
        return because(format!(
            "It was not brought back, because something else is at {path} now."
        ));
    }
    if has_side {
        // Its folder can be gone too, when nothing else was in it.
        if let Some(folder) = side.parent() {
            fs::create_dir_all(folder)?;
        }
        fs::rename(&kept, &side)?;
    }
    if let Err(error) = store.put_back(id, &deleted).await {
        if has_side {
            let _ = fs::rename(&side, &kept);
        }
        return Err(error.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::move_links;

    #[test]
    fn a_copy_shows_its_own_pictures() {
        let text = "![a](plan.canvas/assets/a.png) ![b](./plan.canvas/assets/b.png)\n\n:::diagram{src=\"plan.canvas/diagrams/d.svg\"}\n\n[c](../plan.canvas/c.png) [d](my-plan.canvas/d.png)\n\n[e]: plan.canvas/assets/e.png\n";
        assert_eq!(
            move_links(text, "plan.canvas", "plan-copy.canvas"),
            "![a](plan-copy.canvas/assets/a.png) ![b](./plan-copy.canvas/assets/b.png)\n\n:::diagram{src=\"plan-copy.canvas/diagrams/d.svg\"}\n\n[c](../plan.canvas/c.png) [d](my-plan.canvas/d.png)\n\n[e]: plan-copy.canvas/assets/e.png\n"
        );
        assert_eq!(
            move_links("![](my%20plan.canvas/a.png)", "my plan.canvas", "my plan-copy.canvas"),
            "![](my%20plan-copy.canvas/a.png)"
        );
    }
}
