//! The tool that says where facts are from.

use super::{Call, Result, answer, failed, refuse};
use crate::facts::{Fact, figures_missing};
use crate::words::clip;
use canvas_engine::ToolOutput;
use doc_live::{anchor_of, find_quote, new_id};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct Cite {
    path: String,
    facts: Vec<Stated>,
}

#[derive(Deserialize)]
struct Stated {
    find: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    words: String,
}

impl Call<'_> {
    pub async fn cite(&self, args: Cite) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        let node = page.node()?;
        let facts = &self.canvas.facts;
        let (mut cited, mut wrong, mut notes) = (Vec::new(), Vec::new(), Vec::new());
        for Stated { find, source, words } in &args.facts {
            let name = clip(find, 60);
            let range = match find_quote(&node, find) {
                Ok(range) => range,
                Err(error) => {
                    wrong.push(format!("- \"{name}\": {error}"));
                    continue;
                }
            };
            let anchor = anchor_of(&node, range).map_err(super::call_error)?;
            let (source, said) = match source.trim() {
                "" => (None, String::new()),
                at => match facts.source_in_full(&page.path, at, words.trim()) {
                    Ok((source, said)) => (Some(source), said),
                    Err(why) => {
                        wrong.push(format!("- \"{name}\": {why}"));
                        continue;
                    }
                },
            };
            if let Some(source) = source.as_ref().filter(|source| !source.words.is_empty()) {
                let missing = figures_missing(&anchor.quote, &said);
                if !missing.is_empty() {
                    let missing = missing.join(", ");
                    notes.push(format!(
                        "- \"{name}\": {missing} is not in what {} says.",
                        source.at
                    ));
                }
            }
            cited.push(Fact { id: new_id('f'), anchor, source });
        }
        let without = cited.iter().filter(|fact| fact.source.is_none()).count();
        let count = cited.len();
        if count == 0 && !wrong.is_empty() {
            return refuse(format!("No fact was cited.\n{}", wrong.join("\n")));
        }
        let change = |facts: &mut Vec<Fact>| {
            facts.extend(cited);
            Ok(())
        };
        facts.change(&page.path, &page.live, change).map_err(failed)?;
        let mut text = format!("Cited {}", count - without);
        if without > 0 {
            text += &format!(", and marked {without} as without a source");
        }
        text.push('.');
        if !wrong.is_empty() {
            text += &format!("\nNot cited:\n{}", wrong.join("\n"));
        }
        if !notes.is_empty() {
            text += &format!(
                "\nCheck these. A figure that you worked out is fine when the text says so:\n{}",
                notes.join("\n")
            );
        }
        let summary = json!({
            "path": page.path, "cited": count - without, "without": without, "refused": wrong.len(),
        });
        Ok(answer(summary, text))
    }
}
