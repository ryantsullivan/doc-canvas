//! `check`, `export` and `import_review`.

use super::comments::remove_mark;
use super::{Call, Page, Result, answer, failed, fault, refuse};
use crate::exports::{Checks, Export, Format, Review, View};
use crate::words::{clip, plural};
use canvas_engine::{ToolError, ToolOutput};
use doc_live::{TextIndex, json_text, origin, write_file};
use doc_model::{Mark, Node, Transform, Visit};
use doc_scripts::Failure;
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tokio::task::block_in_place;

const MAX_REVIEW: u64 = 5_000_000;
/// With its pictures.
const MAX_WORD: u64 = 100_000_000;
pub(super) const LEDGER: &str = "review-imports.json";
/// For a comment that an earlier import of the same file brought. That is no news.
const KNOWN: &str = "Already in the doc.";

#[derive(Deserialize)]
pub struct Check {
    path: String,
}

#[derive(Deserialize)]
pub struct ExportArgs {
    path: String,
    format: Format,
    suggestions: Option<View>,
    #[serde(default)]
    anyway: bool,
}

#[derive(Deserialize)]
pub struct ImportReview {
    path: String,
    file: String,
}

impl Call<'_> {
    pub async fn check(&self, args: Check) -> Result<ToolOutput> {
        let page = self.page(&args.path).await?;
        if page.live.has_conflict() {
            let (summary, text) = in_conflict(&page);
            return Ok(answer(summary, text));
        }
        let checks = self.checks(&page)?;
        let mut summary = summary_of(&page, &checks);
        summary["findings"] = found(&checks);
        let after = if checks.ok {
            "Nothing blocks an export."
        } else {
            "Ask the person before exporting past these: they are theirs to decide."
        };
        Ok(answer(summary, format!("{}\n\n{after}", listed(&page, &checks))))
    }

    fn checks(&self, page: &Page) -> Result<Checks> {
        block_in_place(|| self.canvas.exports.check(&page.path, &page.live)).map_err(failed)
    }

    pub async fn export(&self, args: ExportArgs) -> Result<ToolOutput> {
        let page = self.page(&args.path).await?;
        if page.live.has_conflict() {
            // Not even when asked: there is no one text to export.
            let (mut summary, text) = in_conflict(&page);
            summary["exported"] = false.into();
            return Ok(answer(summary, text));
        }
        let checks = self.checks(&page)?;
        let mut summary = summary_of(&page, &checks);
        let (blockers, warnings) = (checks.count("error"), checks.count("warning"));
        if blockers > 0 && !args.anyway {
            summary["findings"] = found(&checks);
            summary["exported"] = false.into();
            let text = format!(
                "{}\n\nNothing was exported. Ask the person: fix these first, or export anyway \
                 (anyway: true) once they say so.",
                listed(&page, &checks)
            );
            return Ok(answer(summary, text));
        }
        let ExportArgs { format, suggestions, .. } = args;
        let view = suggestions.unwrap_or(format.default_view());
        let (path, live, engine) = (&page.path, &page.live, self.engine);
        let author = self.canvas.docs.history.person().await;
        let make =
            || self.canvas.exports.export(path, live, format, view, engine, author.as_deref());
        let Export { bytes, id } = block_in_place(make).map_err(failed)?;
        let file = self.write_export(path, format, &bytes)?;

        let is_page = format == Format::Html;
        let how = match view {
            View::Original => "as the file on disk, without open suggestions",
            View::Accepted => "with every open suggestion accepted",
            View::Tracked if is_page => "with open suggestions marked",
            View::Tracked => "with open suggestions as tracked changes",
        };
        let after = if is_page {
            "It is one offline file: reviewers open it in a browser, comment, and download their review, \
             which comes back with import_review. Printing it makes a PDF."
        } else {
            "Open comments are Word comments. Word tracks what reviewers change: when the file comes \
             back into the repo, import_review brings their changes and comments in."
        };
        let mut text = vec![format!(
            "Exported {path} to {file} ({}), {how}. {after} The exports folder is ignored by git.",
            size(bytes.len())
        )];
        if blockers > 0 {
            let blockers = plural(blockers, "blocker");
            text.push(format!("It was exported past {blockers}, as the person asked."));
        }
        if warnings > 0 {
            let warnings = plural(warnings, "warning");
            text.push(format!("Checks found {warnings}; run check to see them."));
        }
        summary["findings"] = found(&checks);
        summary["exported"] = true.into();
        summary["file"] = file.into();
        summary["bytes"] = bytes.len().into();
        summary["format"] = json!(format);
        summary["suggestions"] = json!(view);
        if let Some(id) = id {
            summary["exportId"] = id.into();
        }
        Ok(answer(summary, text.join("\n")))
    }

    /// Write an export into `<name>.canvas/exports`, which git ignores. Gives its path.
    fn write_export(&self, document: &str, format: Format, bytes: &[u8]) -> Result<String> {
        let workspace = &self.canvas.docs.workspace;
        let folder = workspace.side_folder(document).join("exports");
        workspace.resolve_real(&workspace.name(&folder)).map_err(failed)?;
        fs::create_dir_all(&folder).map_err(failed)?;
        // Never written through a link that someone put there.
        if let Ok(mut ignore) = fs::File::create_new(folder.join(".gitignore")) {
            ignore.write_all(b"*\n").map_err(failed)?;
        }
        let file = folder.join(crate::exports::name(document, format));
        write_file(&file, bytes).map_err(failed)?;
        Ok(workspace.name(&file))
    }

    pub async fn import_review(&self, args: ImportReview) -> Result<ToolOutput> {
        let path = self.path(&args.path)?;
        // One at a time, so that none misses what the other one records.
        let _importing = self.canvas.importing.lock(path.clone()).await;
        let workspace = &self.canvas.docs.workspace;
        let file = self.review_file(&args.file)?;
        if file.starts_with(b"PK") || args.file.to_ascii_lowercase().ends_with(".docx") {
            return self.import_word(&path, &file).await;
        }
        let text = String::from_utf8_lossy(&file).into_owned();
        let ledger = workspace.side_folder(&path).join(LEDGER);
        let ledger_name = workspace.name(&ledger);
        workspace.resolve_real(&ledger_name).map_err(failed)?;
        let applied = read_ledger(&ledger, &ledger_name)?;
        let page = self.editable(&path).await?;
        page.assert_alone()?;
        let read = || self.canvas.exports.review(&path, &page.live, &text, &applied);
        let review = block_in_place(read).map_err(|error| match error.downcast::<Failure>() {
            // Its words are for people.
            Ok(Failure::Threw(error)) if error.name == "ReviewFileError" => {
                ToolError::new(error.message)
            }
            Ok(error) => failed(error),
            Err(error) => failed(error),
        })?;
        let (threads, unplaced) = apply(&page, &review)?;

        // The comments are saved first: the record must never have what a crash could lose.
        let key = canvas_engine::doc_key(crate::KIND, &path);
        if self.engine.docs.flush(&key).await.is_err() {
            let folder = workspace.name(&workspace.side_folder(&path));
            return refuse(format!(
                "The review is in the open doc, but its comments could not be saved to {folder}. Check \
                 that folder can be written, then import the review again."
            ));
        }
        // With git conflicts or another encoding that came meanwhile, nothing was saved.
        let record = json!({ "applied": review.applied_status });
        let is_recorded = !page.live.has_conflict()
            && !page.live.is_not_utf8()
            && write_file(&ledger, json_text(&record)).is_ok();

        let replies = review.added.len() - threads;
        let changed = review.status_changed.len();
        let skipped: Vec<_> = review.skipped.iter().filter(|left| left.reason != KNOWN).collect();
        let reviewer = &review.reviewer;
        let mut lines = vec![format!(
            "Imported {reviewer}'s review of {path}: {}, {replies} {}, {}.",
            plural(threads, "new comment"),
            if replies == 1 { "reply" } else { "replies" },
            plural(changed, "status change")
        )];
        if review.added.is_empty() && changed == 0 {
            lines.push("Nothing new: this review was already imported.".into());
        }
        if unplaced > 0 {
            lines.push(format!(
                "{} could not be placed, because the text is no longer in the doc; they are in the \
                 comments list.",
                plural(unplaced, "new comment")
            ));
        }
        lines.extend(skipped.iter().map(|left| format!("- Left out {}: {}", left.id, left.reason)));
        if !is_recorded {
            lines.push(format!(
                "The review is in, but the record of it in {ledger_name} could not be saved, so importing \
                 this file again could re-apply its resolves and reopens."
            ));
        }
        let summary = json!({
            "path": path,
            "reviewer": reviewer,
            "exportId": review.export_id,
            "newThreads": threads,
            "replies": replies,
            "statusChanged": changed,
            "skipped": skipped.len(),
        });
        Ok(answer(summary, lines.join("\n")))
    }

    fn review_file(&self, name: &str) -> Result<Vec<u8>> {
        let workspace = &self.canvas.docs.workspace;
        // Claude is often given the full path of a file that the person saved in the repo.
        let in_repo = Path::new(name).strip_prefix(workspace.root()).ok();
        let in_repo = in_repo.and_then(Path::to_str).unwrap_or(name);
        let file = workspace.servable(in_repo).ok().flatten();
        let found = file.and_then(|file: PathBuf| Some((fs::metadata(&file).ok()?, file)));
        let Some((_, file)) = found.as_ref().filter(|(about, _)| about.is_file()) else {
            return refuse(format!("There is no review file at {name}."));
        };
        let most = if name.to_ascii_lowercase().ends_with(".docx") { MAX_WORD } else { MAX_REVIEW };
        if found.as_ref().is_some_and(|(about, _)| about.len() > most) {
            return refuse("The review file is too large to be a doc-canvas review.");
        }
        fs::read(file).map_err(failed)
    }
}

/// Put what a review changes into the document. Gives how many threads are new, and how many of those
/// are about text that is no longer there.
pub(super) fn apply(page: &Page, review: &Review) -> Result<(usize, usize)> {
    let mut new = Vec::new();
    for comment in &review.added {
        let id = comment["id"].as_str().unwrap_or_default();
        let thread_id = doc_live::thread_id(comment);
        if id == thread_id {
            if let Some(thread) = review.thread(id) {
                page.live.set_thread(id, thread, origin::CLAUDE_META);
            }
            new.push(id);
        } else if !new.contains(&thread_id) {
            // Others can write in it too, meanwhile.
            page.live.change_thread(thread_id, origin::CLAUDE_META, |thread| {
                if let Some(comments) = thread["comments"].as_array_mut() {
                    comments.push(comment.clone());
                    let text = |comment: &Value, name: &str| {
                        comment[name].as_str().unwrap_or_default().to_owned()
                    };
                    comments.sort_by_key(|comment| {
                        (text(comment, "id") != thread_id, text(comment, "createdAt"))
                    });
                }
            });
        }
    }
    let status = |id: &str| review.thread(id).map_or("", |t| t["status"].as_str().unwrap_or(""));
    for id in &review.status_changed {
        page.live.change_thread(id, origin::CLAUDE_META, |thread| {
            thread["status"] = status(id).into();
            // The first comment keeps it in its file, and the checkout has it there here too.
            thread["comments"][0]["status"] = status(id).into();
        });
    }

    let change = |tr: &mut Transform| {
        let mut unplaced = 0;
        // A resolved thread leaves its text, as one that is resolved here does.
        for id in review.status_changed.iter().filter(|id| status(id) == "resolved") {
            remove_mark(tr, id)?;
        }
        // An open one that is new, or was opened again, goes on its text where that still is.
        let index = TextIndex::new(&tr.doc);
        for thread in review.threads.iter().filter(|thread| thread["status"] == "open") {
            let id = thread["id"].as_str().unwrap_or_default();
            let is_new = new.contains(&id);
            let is_reopened = review.status_changed.iter().any(|other| other == id);
            if !(is_new || is_reopened) || has_mark(&tr.doc, id) {
                continue;
            }
            let place = review.anchor(id).and_then(|anchor| index.locate(&anchor));
            let Some((from, to)) = place.filter(|(from, to)| to > from) else {
                unplaced += usize::from(is_new);
                continue;
            };
            let mark = Mark::new("comment", json!({ "id": id }).as_object())?;
            tr.add_mark(from, to, &mark)?;
        }
        Ok(unplaced)
    };
    let unplaced = page.live.edit(origin::CLAUDE_META, change).map_err(fault)?;
    Ok((new.len(), unplaced))
}

fn has_mark(doc: &Node, id: &str) -> bool {
    let mut has_mark = false;
    doc.visit(|Visit { node, .. }| {
        let is_it = |mark: &Mark| mark.name() == "comment" && mark.attrs().text("id") == id;
        has_mark |= node.marks().iter().any(is_it);
        !has_mark
    });
    has_mark
}

/// The status changes that earlier imports made. When the record cannot be read, nothing is imported:
/// without it, what the author has resolved or opened since could be undone.
pub(super) fn read_ledger(file: &Path, name: &str) -> Result<Vec<String>> {
    #[derive(Deserialize)]
    struct Ledger {
        applied: Vec<String>,
    }
    let Some(text) = crate::workspace::read(file).map_err(failed)? else { return Ok(Vec::new()) };
    match serde_json::from_str::<Ledger>(&text) {
        Ok(ledger) => Ok(ledger.applied),
        Err(_) => refuse(format!(
            "The record of earlier review imports in {name} cannot be read. Restore it from git, or \
             delete it to start the record again; then import the review again."
        )),
    }
}

fn in_conflict(page: &Page) -> (Value, String) {
    let summary = json!({
        "path": page.path, "ok": false, "blocking": 1, "warnings": 0, "notes": 0, "conflict": true,
    });
    let text = format!(
        "{} has git conflict markers, so it cannot be checked or exported. The person resolves them in \
         the canvas first.",
        page.path
    );
    (summary, text)
}

fn summary_of(page: &Page, checks: &Checks) -> Value {
    json!({
        "path": page.path,
        "ok": checks.ok,
        "blocking": checks.count("error"),
        "warnings": checks.count("warning"),
        "notes": checks.count("info"),
    })
}

/// What the text that goes with a summary does not say of the findings: their rules and what they are about,
/// in the same order.
fn found(checks: &Checks) -> Value {
    let brief = checks.findings.iter().map(|finding| {
        let mut brief = json!({ "rule": finding.rule });
        for (name, id) in [
            ("blockId", &finding.block_id),
            ("target", &finding.target),
            ("ref", &finding.reference),
        ] {
            if !id.is_empty() {
                brief[name] = json!(id);
            }
        }
        brief
    });
    brief.collect()
}

/// What the checks found, a line for each.
fn listed(page: &Page, checks: &Checks) -> String {
    let mut lines = vec![format!("Checks for {}: {}.", page.path, checks.summary)];
    if !checks.findings.is_empty() {
        lines.push(String::new());
    }
    for finding in &checks.findings {
        let kind = match &*finding.severity {
            "error" => "Blocker",
            "warning" => "Warning",
            _ => "Note",
        };
        let place = match &*finding.block_id {
            "" => String::new(),
            id => format!(" in {id}"),
        };
        let quote = match &*finding.quote {
            "" => String::new(),
            quote => format!(" (\"{}\")", clip(quote, 60)),
        };
        lines.push(format!("- {kind}{place}: {}{quote}", finding.message));
    }
    lines.join("\n")
}

/// `812 bytes`, `14 KB`, `2.3 MB`.
fn size(bytes: usize) -> String {
    const KB: usize = 1024;
    match bytes {
        0..KB => plural(bytes, "byte"),
        KB..0x10_0000 => format!("{} KB", (bytes + KB / 2) / KB),
        _ => format!("{:.1} MB", bytes as f64 / (KB * KB) as f64),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_size_is_in_words() {
        for (bytes, words) in
            [(1, "1 byte"), (812, "812 bytes"), (14_336, "14 KB"), (2_411_725, "2.3 MB")]
        {
            assert_eq!(super::size(bytes), words);
        }
    }
}
