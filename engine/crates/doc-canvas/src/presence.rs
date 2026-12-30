//! Claude as the page shows it, and what the people there have selected.

use crate::writers::Hand;
use canvas_engine::{LiveDoc, Presence};
use doc_live::Live;
use serde_json::{Value, json};
use std::sync::Arc;

pub struct Claude<'a> {
    pub live: &'a Live,
    pub presence: &'a Presence,
    /// When it is one of several.
    pub one_of: Option<OneOf<'a>>,
}

/// One of several Claudes, and the document that it works in.
pub struct OneOf<'a> {
    pub hand: &'a Hand,
    pub path: &'a str,
    pub shared: &'a Arc<LiveDoc>,
}

/// What a person has selected. The two positions are the same for a cursor.
#[derive(Clone, Debug)]
pub struct Selection {
    pub name: String,
    pub from: usize,
    pub to: usize,
    /// When the person last did something, in milliseconds.
    pub changed: u64,
}

impl<'a> Claude<'a> {
    /// Show that Claude is here, if the page does not know yet.
    pub fn arrive(&self) {
        // Also for one of several: all changes come from here, and pages know them as Claude's by this id.
        if self.presence.state::<Value>(self.presence.client_id()).is_none() {
            Claude { live: self.live, presence: self.presence, one_of: None }.show(None, None);
        }
    }

    /// Show what Claude does and where, until the answer is dropped.
    pub fn work(self, status: impl Into<String>, range: Option<(usize, usize)>) -> Working<'a> {
        let place = range.and_then(|(from, to)| self.live.cursor(from, to));
        let working = Working { claude: self, status: status.into() };
        working.at(place);
        working
    }

    fn show(&self, status: Option<&str>, place: Option<Value>) {
        if let Some(OneOf { hand, path, shared }) = &self.one_of {
            return hand.show(path, shared, status, place);
        }
        let mut state = json!({
            "user": { "name": "AI", "color": "#c2410c", "kind": "claude" },
            "working": place,
            "cursor": place,
        });
        if let Some(status) = status {
            state["status"] = status.into();
        }
        // It only shows something, so the work goes on when it fails.
        let _ = self.presence.set_local_state(state);
    }

    /// Whether someone has the page open.
    pub fn is_watched(&self) -> bool {
        let me = self.presence.client_id();
        let mut others = self.presence.iter().filter(|(client, _)| *client != me);
        others.any(|(client, _)| {
            let state = self.presence.state::<Value>(client).unwrap_or_default();
            state["user"]["kind"].as_str().is_some_and(|kind| kind != "claude")
        })
    }

    /// What each person who has the page open has selected.
    pub fn selections(&self) -> Vec<Selection> {
        let others =
            self.presence.iter().filter(|(client, _)| *client != self.presence.client_id());
        let clients: Vec<_> = others.map(|(client, _)| client).collect();
        let selections = clients.into_iter().filter_map(|client| {
            let state: Value = self.presence.state(client)?;
            if state["user"]["kind"] == "claude" {
                return None;
            }
            let (from, to) = self.live.selection(&state["cursor"])?;
            Some(Selection {
                name: state["user"]["name"].as_str().unwrap_or("Someone").into(),
                from,
                to,
                changed: self.presence.meta(client).map_or(0, |(_, changed)| changed),
            })
        });
        selections.collect()
    }
}

pub struct Working<'a> {
    claude: Claude<'a>,
    status: String,
}

impl Working<'_> {
    /// Show the part of the document that Claude is at now, as [`Live::cursor`] gives it.
    pub fn at(&self, place: Option<Value>) {
        self.claude.show(Some(&self.status), place);
    }
}

impl Drop for Working<'_> {
    fn drop(&mut self) {
        self.claude.show(None, None);
    }
}
