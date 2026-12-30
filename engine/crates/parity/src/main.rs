//! The Rust side of `pnpm engine:parity`: reads one request per line, as JSON, and answers each with
//! one line. Its own tests repeat recorded requests.

mod changes;
mod trees;

use changes::Change;
use doc_live::{Choice, Part};
use doc_markdown::{Node, Preserver, Suggestions, serialize};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::sync::Mutex;

/// What the last panic said.
static TROUBLE: Mutex<String> = Mutex::new(String::new());

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Parse { source: String },
    Serialize(Document),
    Preserve { base: String, document: Document },
    Change { doc: Node, changes: Vec<Change>, parts: Vec<(usize, usize)> },
    Merge { live: Live, base: String, disk: String },
    Conflicts { source: String, choice: String },
    Tree(trees::Tree),
}

#[derive(Deserialize)]
struct Live {
    doc: Node,
    frontmatter: Option<String>,
}

#[derive(Deserialize)]
struct Document {
    doc: Node,
    frontmatter: Option<String>,
    accepted: bool,
}

impl Document {
    fn suggestions(&self) -> Suggestions {
        if self.accepted { Suggestions::Accepted } else { Suggestions::Original }
    }
}

fn merge(live: &Live, base: &str, disk: &str) -> doc_live::Result<Value> {
    let doc = doc_model::Node::from_json(&live.doc)?;
    let mut ids = (0..).map(|number| format!("s{number}"));
    let now = "1970-01-01T00:00:00.000Z";
    let frontmatter = live.frontmatter.as_deref();
    let merged = doc_live::merge_from_disk(&doc, frontmatter, base, disk, now, || {
        ids.next().unwrap_or_default()
    })?;
    Ok(json!({
        "doc": merged.doc.to_json(),
        "frontmatter": merged.frontmatter,
        "conflicts": merged.conflicts.len(),
        "suggestions": merged.conflicts,
    }))
}

fn resolve(source: &str, choice: &str) -> doc_live::Result<Value> {
    let hunks: Vec<_> = doc_live::parse_conflicts(source)
        .into_iter()
        .filter_map(|part| match part {
            Part::Conflict(hunk) => Some(json!({
                "ours": hunk.ours, "theirs": hunk.theirs, "base": hunk.base,
                "oursLabel": hunk.ours_label, "theirsLabel": hunk.theirs_label,
            })),
            Part::Text(_) => None,
        })
        .collect();
    let choice = match choice {
        "ours" => Choice::Ours,
        "theirs" => Choice::Theirs,
        _ => Choice::Both,
    };
    let resolved = doc_live::resolve_conflicts(source, &vec![choice; hunks.len()])?;
    Ok(json!({ "hunks": hunks, "resolved": resolved }))
}

fn answer(request: Request) -> Value {
    match request {
        Request::Parse { source } => {
            let parsed = match doc_markdown::parse(&source) {
                Ok(parsed) => parsed,
                Err(error) => return json!({ "error": error.to_string() }),
            };
            // The TypeScript version counts in UTF-16 code units.
            let units = |at: usize| parsed.normalised[..at].encode_utf16().count();
            let ranges: Vec<_> = parsed
                .ranges
                .iter()
                .map(|range| {
                    range.as_ref().map(|r| json!({ "from": units(r.start), "to": units(r.end) }))
                })
                .collect();
            json!({ "frontmatter": parsed.frontmatter, "doc": parsed.doc, "ranges": ranges })
        }
        Request::Serialize(document) => {
            let frontmatter = document.frontmatter.as_deref();
            serialize(&document.doc.content, frontmatter, document.suggestions()).into()
        }
        Request::Preserve { base, document } => {
            let mut preserver = Preserver::default();
            let frontmatter = document.frontmatter.as_deref();
            let content = &document.doc.content;
            let first = preserver.write(Some(&base), content, frontmatter, document.suggestions());
            // Again, from what is remembered of the first time.
            let second =
                preserver.write(Some(&first), content, frontmatter, document.suggestions());
            json!([first, second])
        }
        Request::Change { doc, changes, parts } => changes::answer(&doc, &changes, &parts)
            .unwrap_or_else(|error| json!({ "error": error.to_string() })),
        Request::Merge { live, base, disk } => merge(&live, &base, &disk).unwrap_or_default(),
        Request::Conflicts { source, choice } => resolve(&source, &choice).unwrap_or_default(),
        Request::Tree(tree) => {
            tree.answer().unwrap_or_else(|error| json!({ "error": error.to_string() }))
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    std::panic::set_hook(Box::new(|info| *TROUBLE.lock().unwrap() = info.to_string()));
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let request = serde_json::from_str(&line?)?;
        let result = std::panic::catch_unwind(|| answer(request))
            .unwrap_or_else(|_| json!({ "panic": TROUBLE.lock().unwrap().clone() }));
        writeln!(out, "{result}")?;
        out.flush()?;
    }
    Ok(())
}

/// What only the program does, on random files and changes: saving, changes with their side files, and merging
/// a file that changed on disk. The answers are those of the Node program that there was until December 2026.
/// After a change that is meant, `RECORD=1` writes them anew: look at what differs.
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    fn check(name: &str) {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("recorded").join(name);
        let text = fs::read_to_string(&path).unwrap();
        let lines = text.lines().map(|line| {
            let mut recorded: Value = serde_json::from_str(line).unwrap();
            let now = answer(serde_json::from_value(recorded["request"].clone()).unwrap());
            if std::env::var_os("RECORD").is_none() {
                assert_eq!(recorded["answer"], now, "for {}", recorded["request"]);
            }
            recorded["answer"] = now;
            format!("{recorded}\n")
        });
        let now: String = lines.collect();
        if std::env::var_os("RECORD").is_some() {
            fs::write(&path, now).unwrap();
        }
    }

    #[test]
    fn a_file_is_written_as_before() {
        check("preserve.jsonl");
    }

    #[test]
    fn changes_are_made_as_before() {
        check("change.jsonl");
    }

    #[test]
    fn a_change_on_disk_is_merged_as_before() {
        check("merge.jsonl");
    }
}
