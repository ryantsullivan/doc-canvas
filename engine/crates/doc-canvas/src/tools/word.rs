//! `import_review` for a Word document that comes back with changes and comments.

use super::exports::{LEDGER, apply as add_comments, read_ledger};
use super::{Call, Result, answer, failed, refuse};
use crate::word::{self, Change, Done};
use crate::words::{clip, plural};
use canvas_engine::ToolOutput;
use doc_live::{Author, AuthorKind, Suggestion, json_text, new_id, time, write_file};
use serde_json::json;
use tokio::task::block_in_place;

/// In the record of imports, before what stands for a change that was made.
const CHANGE: &str = "word:";
/// How many changes that found no place are told one by one.
const TOLD: usize = 20;

/// What a change was, so that a second import of it does nothing, also after someone decided on it.
fn mark(change: &Change, said: &(String, String), place: &str, nth: usize) -> String {
    let word::By { name, date } = &change.by;
    let (old, new) = said;
    format!("{CHANGE}{}", word::hash(&format!("{name}\n{date}\n{old}\n{new}\n{place}\n{nth}"), 16))
}

impl Call<'_> {
    pub(super) async fn import_word(&self, path: &str, bytes: &[u8]) -> Result<ToolOutput> {
        let workspace = &self.canvas.docs.workspace;
        let mut file = block_in_place(|| word::read(bytes)).or_else(refuse)?;
        let ledger = workspace.side_folder(path).join(LEDGER);
        let ledger_name = workspace.name(&ledger);
        workspace.resolve_real(&ledger_name).map_err(failed)?;
        let mut applied = read_ledger(&ledger, &ledger_name)?;
        let page = self.editable(path).await?;
        page.assert_alone()?;
        let node = page.node()?;
        if !word::know(&mut file, &node) {
            return refuse(format!(
                "None of the text of this Word document is in {path}. Check that it is a copy of this doc."
            ));
        }
        let _working = page.claude().work("Bringing in the changes from Word", None);

        // The comments first: they are on the text as it was sent.
        let (mut threads, mut unplaced, mut replies, mut settled) = (0, 0, 0, 0);
        let mut people: Vec<String> = Vec::new();
        for review in word::reviews(path, &node, &file, &page.live.threads()) {
            let text = review.to_string();
            let read = || self.canvas.exports.review(path, &page.live, &text, &applied);
            let review = block_in_place(read).map_err(failed)?;
            let (new, lost) = add_comments(&page, &review)?;
            threads += new;
            unplaced += lost;
            replies += review.added.len() - new;
            settled += review.status_changed.len();
            if !(review.added.is_empty() && review.status_changed.is_empty()
                || people.contains(&review.reviewer))
            {
                people.push(review.reviewer);
            }
            applied = review.applied_status;
        }

        let both = block_in_place(|| word::track(&mut file, &node));
        let (mut made, mut known, mut lost) = (0, 0, Vec::new());
        let mut seen: Vec<String> = Vec::new();
        for change in word::changes(&file.paras) {
            let said = word::said(&file.paras, &change.what);
            let place = word::place(&file.paras, &change.what);
            let mut marks = (0..).map(|nth| mark(&change, &said, &place, nth));
            let mark = marks.find(|mark| !seen.contains(mark)).unwrap_or_default();
            seen.push(mark.clone());
            if applied.contains(&mark) {
                known += 1;
                continue;
            }
            let word::By { name, date } = &change.by;
            let name = if name.is_empty() { "Word" } else { name };
            let by = Suggestion {
                id: new_id('s'),
                author: Author { kind: AuthorKind::Person, name: name.into() },
                reason: "Changed in Word".into(),
                created_at: if date.is_empty() { time::now() } else { date.clone() },
            };
            let done = page.change(Some(&by), |tr| {
                match word::apply(tr, &file.paras, &change.what, &by)? {
                    Done::Made => Ok(Done::Made),
                    // Nothing may be left of a change that stopped halfway.
                    other => Err(doc_live::Error::Call(format!("{other:?}"))),
                }
            });
            match done {
                Ok(_) => {
                    made += 1;
                    applied.push(mark);
                    if !people.contains(&by.author.name) {
                        people.push(by.author.name);
                    }
                }
                Err(error) if error.to_string() == format!("{:?}", Done::Known) => known += 1,
                Err(_) => lost.push((name.to_owned(), said)),
            }
        }

        // They are saved first: the record must never have what a crash could lose.
        let key = canvas_engine::doc_key(crate::KIND, path);
        if self.engine.docs.flush(&key).await.is_err() {
            let folder = workspace.name(&workspace.side_folder(path));
            return refuse(format!(
                "The changes are in the open doc, but they could not be saved to {folder}. Check that folder \
                 can be written, then import the file again."
            ));
        }
        let is_recorded = !page.live.has_conflict()
            && !page.live.is_not_utf8()
            && write_file(&ledger, json_text(&json!({ "applied": applied }))).is_ok();

        let of = match &people[..] {
            [] => String::new(),
            [one] => format!(" by {one}"),
            [start @ .., last] => format!(" by {} and {last}", start.join(", ")),
        };
        let mut lines = vec![format!(
            "Imported the Word copy of {path}: {}{of}, {}, {replies} {}, {}.",
            plural(made, "suggestion"),
            plural(threads, "new comment"),
            if replies == 1 { "reply" } else { "replies" },
            plural(settled, "resolved thread"),
        )];
        if made + threads + replies + settled == 0
            && lost.is_empty()
            && both.is_empty()
            && file.charts.is_empty()
        {
            lines.push(match known {
                0 => "Nothing in it was changed.".into(),
                _ => "Nothing new: all that changed in it is in the doc already.".into(),
            });
        }
        if made > 0 {
            lines.push("The person accepts or rejects them on the page, as any suggestion.".into());
        }
        if unplaced > 0 {
            lines.push(format!(
                "{} could not be placed, because the text is no longer in the doc; they are in the comments \
                 list.",
                plural(unplaced, "new comment")
            ));
        }
        if !lost.is_empty() || !both.is_empty() {
            lines.push(
                "These were not brought in, because the text around them is another one now, or because they \
                 are in a part that has no text of its own here. Look at each, and suggest what still counts:"
                    .into(),
            );
            let words = |text: &str| format!("\"{}\"", clip(text.trim(), 200));
            let told = lost.iter().map(|(name, (old, new))| match (old.trim(), new.trim()) {
                ("", "") => format!("- {name} changed a picture, a formula or an empty line."),
                ("", new) => format!("- {name} added {}", words(new)),
                (old, "") => format!("- {name} deleted {}", words(old)),
                (old, new) => format!("- {name} changed {} to {}", words(old), words(new)),
            });
            let told = told.chain(both.iter().map(|text| {
                format!("- Changed without being tracked; it reads now: {}", words(text))
            }));
            lines.extend(told.take(TOLD));
            let more = (lost.len() + both.len()).saturating_sub(TOLD);
            if more > 0 {
                lines.push(format!("- And {more} more."));
            }
        }
        for chart in &file.charts {
            lines.push(format!(
                "Somebody changed the rows of the chart \"{}\" in Word. They were not brought in. Compare them \
                 with the chart here, and suggest what changed:\n{}",
                clip(&chart.title, 200),
                chart.rows
            ));
        }
        let mut left = Vec::new();
        if file.looks > 0 {
            left.push(plural(file.looks, "formatting change"));
        }
        if file.rows > 0 {
            left.push(plural(file.rows, "added or deleted table row"));
        }
        if file.footnotes > 0 {
            left.push(format!("{} in footnotes", plural(file.footnotes, "change")));
        }
        if !left.is_empty() {
            lines.push(format!("Left out: {}. Tell the person.", left.join(" and ")));
        }
        if !is_recorded {
            lines.push(format!(
                "The record of this import in {ledger_name} could not be saved, so importing the file again \
                 could bring back what was rejected."
            ));
        }
        let summary = json!({
            "path": path,
            "suggestions": made,
            "newThreads": threads,
            "replies": replies,
            "statusChanged": settled,
            "known": known,
            "notPlaced": lost.len() + both.len(),
            "tracked": file.is_tracking,
        });
        Ok(answer(summary, lines.join("\n")))
    }
}
