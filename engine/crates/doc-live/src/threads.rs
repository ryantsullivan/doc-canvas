//! Comment files and the threads that they make. They are JSON as it is, so that what another version
//! puts in a file stays there.

use crate::any::in_order_of;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

fn text<'a>(file: &'a Value, name: &str) -> &'a str {
    file[name].as_str().unwrap_or_default()
}

/// The thread that a comment is in: that of its first comment, which has the same id.
pub fn thread_id(file: &Value) -> &str {
    Some(text(file, "threadId")).filter(|id| !id.is_empty()).unwrap_or(text(file, "id"))
}

/// The threads that these files make, by id and the oldest first. Replies to a thread that is not there
/// are left out.
pub fn assemble_threads(files: &[Value]) -> Vec<(String, Value)> {
    let mut by_thread: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
    for file in files {
        by_thread.entry(thread_id(file)).or_default().push(file);
    }
    let threads = by_thread.into_iter().filter_map(|(id, mut files)| {
        files.sort_by_key(|file| (text(file, "id") != id, text(file, "createdAt")));
        let first = files.first().filter(|file| text(file, "id") == id)?;
        let anchor = first.get("anchor").filter(|anchor| anchor.is_object())?;
        let status = first.get("status").and_then(Value::as_str).unwrap_or("open");
        let comments: Value = files.iter().map(|file| without_place(file)).collect();
        let thread = [
            ("id", id.into()),
            ("anchor", anchor.clone()),
            ("status", status.into()),
            ("comments", comments),
        ];
        Some((text(first, "createdAt"), id, Map::from_iter(thread.map(|(k, v)| (k.into(), v)))))
    });
    let mut threads: Vec<_> = threads.collect();
    threads.sort_by_key(|(created_at, id, _)| (*created_at, *id));
    threads.into_iter().map(|(_, id, thread)| (id.into(), thread.into())).collect()
}

/// A comment without what is said of its thread.
fn without_place(file: &Value) -> Value {
    let fields = file.as_object().into_iter().flatten();
    let rest = fields.filter(|(name, _)| !matches!(name.as_str(), "anchor" | "status"));
    rest.map(|(name, value)| (name.clone(), value.clone())).collect::<Map<_, _>>().into()
}

/// The files of a thread, whose first comment says where it is.
pub fn comment_files(id: &str, thread: &Value, anchor: Value) -> Vec<Value> {
    /// In the order in which a comment is made; anything else comes after these.
    const FIELDS: [&str; 7] =
        ["id", "threadId", "author", "body", "createdAt", "editedAt", "toClaude"];
    let author = json!({ "kind": "", "name": "" });
    let place = json!({
        "quote": "", "prefix": "", "suffix": "", "part": { "diagram": "", "name": "", "text": "" },
    });
    let anchor = in_order_of(&place, &anchor);
    let comments = thread["comments"].as_array().into_iter().flatten().enumerate();
    let files = comments.map(|(index, comment)| {
        let comment = without_place(comment);
        let mut file = Map::new();
        for name in FIELDS {
            if name == "threadId" {
                file.insert(name.into(), id.into());
            } else if let Some(value) = comment.get(name) {
                file.insert(name.into(), in_order_of(&author, value));
            }
        }
        for (name, value) in comment.as_object().into_iter().flatten() {
            file.entry(name.clone()).or_insert_with(|| value.clone());
        }
        if index == 0 {
            file.insert("anchor".into(), anchor.clone());
            file.insert("status".into(), thread["status"].clone());
        }
        file.into()
    });
    files.collect()
}
