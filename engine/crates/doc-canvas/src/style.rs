//! What Claude learns of how people here want their documents written. A rule is offered by Claude, and goes
//! into `writing-style.md` only when a person agrees to it on the page. That file is theirs: a plain document
//! in the repository, which they can change like any other.
//!
//! What is not agreed yet is in `style.json` in the state folder, which git ignores: the rules on offer,
//! those a person did not want, and the last suggestions of Claude that were rejected.

use crate::docs::Docs;
use crate::words::{clip, squeeze};
use crate::workspace::{read, read_document};
use canvas_engine::docs::write_atomic;
use doc_live::{list_suggestions, new_id, origin};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// The document with the rules, at the root of the repository.
pub const FILE: &str = "writing-style.md";
const INTRODUCTION: &str = "# Writing style\n\nHow the AI writes in the documents of this repository. A person \
                            agreed to each rule. Change or delete any of them.\n";
/// As much of the rules as Claude is told.
const TOLD: usize = 3000;
/// The longest rule, in characters.
pub const RULE: usize = 240;
/// How many rejected suggestions, and rules that were not wanted, are remembered.
const REMEMBERED: usize = 40;
/// How many earlier rejections are told again to a Claude that has not seen them.
const EARLIER: usize = 5;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Offer {
    pub id: String,
    /// The document in which the person is asked.
    pub doc: String,
    pub rule: String,
    /// Where it comes from, such as "You rejected three longer openings".
    pub why: String,
}

/// A suggestion of Claude's that a person rejected.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rejected {
    pub id: String,
    #[serde(default)]
    pub doc: String,
    #[serde(default)]
    pub before: String,
    #[serde(default)]
    pub after: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    told: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    #[serde(default)]
    offers: Vec<Offer>,
    #[serde(default)]
    unwanted: Vec<String>,
    #[serde(default)]
    rejected: Vec<Rejected>,
}

/// What this run of Claude has been told.
#[derive(Default)]
struct Told {
    rules: String,
    earlier: bool,
}

pub struct Style {
    docs: Arc<Docs>,
    /// Held while the file with what is not agreed is read and written.
    told: Mutex<Told>,
}

/// A rule on one line, without the mark of a list.
fn one_line(rule: &str) -> String {
    squeeze(rule.trim().trim_start_matches(['-', '*', '•']))
}

/// The rules of a file, for comparing.
fn plain(rule: &str) -> String {
    let words = rule.chars().filter(|letter| letter.is_alphanumeric() || letter.is_whitespace());
    squeeze(&words.collect::<String>().to_lowercase())
}

/// The text of the document with one rule more, after the rules that it has.
fn with_rule(text: &str, rule: &str) -> String {
    if text.trim().is_empty() {
        return format!("{INTRODUCTION}\n- {rule}\n");
    }
    let end = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let body = text.trim_end();
    let last = body.lines().last().unwrap_or_default().trim_start();
    // The rules can have the mark that the person likes.
    let mark = ["- ", "* ", "+ "].into_iter().find(|mark| last.starts_with(mark));
    let gap = if mark.is_some() { end.to_owned() } else { end.repeat(2) };
    format!("{body}{gap}{}{rule}{end}", mark.unwrap_or("- "))
}

impl Style {
    pub fn new(docs: Arc<Docs>) -> Self {
        Self { docs, told: Mutex::default() }
    }

    fn store(&self) -> PathBuf {
        self.docs.workspace.state_dir().join("style.json")
    }

    /// What is not agreed yet. It is a help and no more: a file that cannot be read counts as none.
    fn stored(&self) -> Stored {
        let text = read(&self.store()).ok().flatten();
        text.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }

    fn keep(&self, stored: &Stored) -> anyhow::Result<()> {
        let file = self.store();
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        Ok(write_atomic(&file, serde_json::to_string_pretty(stored)?.as_bytes())?)
    }

    fn rules(&self) -> anyhow::Result<String> {
        let text = read_document(&self.docs.workspace.root().join(FILE)).map_err(|error| {
            match error.kind() {
                std::io::ErrorKind::InvalidData => {
                    anyhow::anyhow!("{FILE} is not saved as UTF-8 text. Convert it first.")
                }
                _ => error.into(),
            }
        })?;
        Ok(text.unwrap_or_default())
    }

    /// Whether the file can take a rule without a loss.
    pub fn is_writable(&self) -> bool {
        self.rules().is_ok()
    }

    /// Offer the person a rule. `Err` says why not, for Claude.
    pub fn offer(&self, doc: &str, rule: &str, why: &str) -> anyhow::Result<Result<Offer, String>> {
        let _one = self.told.lock().unwrap();
        let rule = one_line(rule);
        if rule.is_empty() || rule.chars().count() > RULE {
            return Ok(Err(format!("A rule is one sentence of at most {RULE} characters.")));
        }
        let same = plain(&rule);
        if self.rules()?.lines().any(|line| plain(line) == same) {
            return Ok(Err(format!("{FILE} has that rule already.")));
        }
        let mut stored = self.stored();
        if stored.unwanted.iter().any(|unwanted| plain(unwanted) == same) {
            return Ok(Err("The person did not want that rule. Do not offer it again.".into()));
        }
        if let Some(open) = stored.offers.iter().find(|offer| offer.doc == doc) {
            return Ok(Err(format!(
                "The person has not answered yet about \"{}\". Offer one rule at a time.",
                open.rule
            )));
        }
        let why = clip(why, RULE);
        let offer = Offer { id: new_id('r'), doc: doc.into(), rule, why };
        stored.offers.push(offer.clone());
        self.keep(&stored)?;
        self.show_all(&stored);
        Ok(Ok(offer))
    }

    /// The person's answer to an offer: the rule as they want it, or no. `None` when it is not there any more.
    pub fn answer(&self, id: &str, rule: Option<&str>) -> anyhow::Result<Option<()>> {
        let _one = self.told.lock().unwrap();
        let mut stored = self.stored();
        let Some(place) = stored.offers.iter().position(|offer| offer.id == id) else {
            self.show_all(&stored);
            return Ok(None);
        };
        let offer = stored.offers.remove(place);
        match rule.map(one_line).filter(|rule| !rule.is_empty()) {
            Some(rule) => {
                let text = with_rule(&self.rules()?, &clip(&rule, RULE));
                write_atomic(&self.docs.workspace.root().join(FILE), text.as_bytes())?;
            }
            None => {
                stored.unwanted.push(offer.rule);
                let extra = stored.unwanted.len().saturating_sub(REMEMBERED);
                stored.unwanted.drain(..extra);
            }
        }
        self.keep(&stored)?;
        self.show_all(&stored);
        Ok(Some(()))
    }

    /// Remember suggestions of Claude's that the person rejected on the page.
    pub fn rejected(&self, doc: &str, list: Vec<Rejected>) -> anyhow::Result<()> {
        let _one = self.told.lock().unwrap();
        let mut stored = self.stored();
        for mut one in list {
            one.doc = doc.into();
            one.told = false;
            for text in [&mut one.before, &mut one.after, &mut one.reason] {
                *text = clip(text, 100);
            }
            stored.rejected.retain(|old| old.id != one.id);
            stored.rejected.push(one);
        }
        let extra = stored.rejected.len().saturating_sub(REMEMBERED);
        stored.rejected.drain(..extra);
        self.keep(&stored)
    }

    /// Show each open document the rule that is offered in it.
    pub fn show(&self) {
        let _one = self.told.lock().unwrap();
        self.show_all(&self.stored());
    }

    fn show_all(&self, stored: &Stored) {
        for (path, live) in self.docs.open_documents() {
            let offer = stored.offers.iter().find(|offer| offer.doc == path);
            let shown = offer.map_or(
                Value::Null,
                |offer| json!({ "id": offer.id, "rule": offer.rule, "why": offer.why }),
            );
            if live.meta("ruleOffer") != shown {
                live.set_meta("ruleOffer", &shown, origin::UNSAVED);
            }
        }
    }

    /// What Claude has to know of how people here want it, or nothing when it knows. The rules are said
    /// again when they change, and `always` says them in any case.
    pub fn news(&self, always: bool) -> anyhow::Result<String> {
        let mut told = self.told.lock().unwrap();
        // One that cannot be read keeps nobody from the document.
        let rules = self.rules().unwrap_or_default();
        let mut text = Vec::new();
        if !rules.trim().is_empty() && (always || told.rules != rules) {
            let short = crate::words::cut(rules.trim(), TOLD);
            text.push(format!("Follow {FILE}, which people here agreed to:\n{short}"));
        }
        told.rules = rules;
        let mut stored = self.stored();
        // One that was brought back with Undo is open again.
        let open: Vec<_> = self.docs.open_documents().into_iter().collect();
        let is_open = |one: &Rejected| {
            let live = open.iter().find(|(path, _)| *path == one.doc);
            let node = live.and_then(|(_, live)| live.node().ok());
            node.is_some_and(|node| list_suggestions(&node).iter().any(|open| open.id == one.id))
        };
        let count = stored.rejected.len();
        if stored.rejected.iter().any(|one| !one.told) {
            stored.rejected.retain(|one| one.told || !is_open(one));
        }
        let line = |one: &Rejected| {
            let change = match (&*one.before, &*one.after) {
                ("", after) => format!("add \"{after}\""),
                (before, "") => format!("cut \"{before}\""),
                (before, after) => format!("\"{after}\" for \"{before}\""),
            };
            let reason = if one.reason.is_empty() { "no reason" } else { &one.reason };
            format!("- {change} ({reason})")
        };
        let (old, new): (Vec<_>, Vec<_>) = stored.rejected.iter().partition(|one| one.told);
        if !new.is_empty() {
            text.push(
                "The person rejected these suggestions of yours. Do not make them again:".into(),
            );
            text.extend(new.iter().map(|one| line(one)));
            if !told.earlier && !old.is_empty() {
                text.push("Rejected earlier:".into());
                text.extend(old.iter().rev().take(EARLIER).map(|one| line(one)));
            }
            if new.len() + old.len() > 1 {
                text.push(
                    "If several share a reason that holds beyond this passage, offer it once with \
                     `offer_rule`."
                        .into(),
                );
            }
            told.earlier = true;
        }
        if !new.is_empty() || count != stored.rejected.len() {
            stored.rejected.iter_mut().for_each(|one| one.told = true);
            self.keep(&stored)?;
        }
        Ok(text.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_goes_after_those_that_are_there() {
        let first = with_rule("", "Say about.");
        assert!(first.starts_with("# Writing style\n\n") && first.ends_with("\n\n- Say about.\n"));
        assert!(with_rule(&first, "Be short.").ends_with("\n- Say about.\n- Be short.\n"));
        assert_eq!(with_rule("# Ours\r\n\r\n* One\r\n", "Two"), "# Ours\r\n\r\n* One\r\n* Two\r\n");
        assert_eq!(with_rule("# Ours\n\nWords.", "Two"), "# Ours\n\nWords.\n\n- Two\n");
    }

    #[test]
    fn a_rule_is_one_line_and_compared_by_its_words() {
        assert_eq!(one_line(" - Say\n  \"about\". "), "Say \"about\".");
        assert_eq!(plain("- Say **about**."), plain("say about"));
    }
}
