//! Documents and the other files of the project: a section of a document shown in another canvas, the files
//! that a document shows and links to, and blocks of other files placed in it.

use std::sync::Arc;

use canvas_engine::embed::{EmbedOption, EmbedRef, EmbedRequest, EmbedView};
use canvas_engine::{Engine, How, Place, ToolError, Use, doc_key, link_target};
use doc_live::{Live, has_conflicts, origin};
use doc_markdown::{Node, Suggestions};
use serde_json::json;

use crate::cover::{Frame, draw_in, text};
use crate::docs::title;
use crate::headings::Slugs;
use crate::presence::Claude;
use crate::tools::blocks::{as_address, atom, path_from, place_after, with_new_ids};
use crate::workspace::read;
use crate::{Canvas, KIND};

fn attr<'a>(node: &'a Node, name: &str) -> &'a str {
    node.attrs.as_ref().and_then(|attrs| attrs.get(name)?.as_str()).unwrap_or_default()
}

fn level(node: &Node) -> u64 {
    node.attrs.as_ref().and_then(|attrs| attrs.get("level")?.as_u64()).unwrap_or(1)
}

/// The headings at the top of a document: where each is, its level, its name and its words. Those in quotes
/// and callouts have names as well, but no section.
fn headings(doc: &Node) -> Vec<(usize, u64, String, String)> {
    fn look(node: &Node, slugs: &mut Slugs) {
        slugs.see(node);
        node.content.iter().for_each(|inside| look(inside, slugs));
    }
    let mut slugs = Slugs::default();
    let mut out = Vec::new();
    for (at, block) in doc.content.iter().enumerate() {
        match block.kind.as_str() {
            "heading" => {
                let slug = slugs.see(block).unwrap_or_default();
                out.push((at, level(block), slug, text(block).trim().to_string()));
            }
            _ => look(block, &mut slugs),
        }
    }
    out.retain(|(.., words)| !words.is_empty());
    out
}

/// The blocks of a section, from its heading to the next one of its level, and its heading.
fn section<'a>(doc: &'a Node, slug: &str) -> Option<(&'a [Node], String)> {
    let all = headings(doc);
    let n = all.iter().position(|(_, _, own, _)| own == slug)?;
    let (start, level, _, words) = &all[n];
    let end = all[n + 1..].iter().find(|(_, other, ..)| other <= level);
    let end = end.map_or(doc.content.len(), |(at, ..)| *at);
    Some((&doc.content[*start..end], words.clone()))
}

/// Addresses in text that is kept as it was written: of HTML tags, and of `[name]: address`.
fn written(source: &str) -> Vec<(How, String)> {
    let mut out = Vec::new();
    for (name, how) in [("href=", How::Links), ("src=", How::Shows)] {
        for (at, _) in source.match_indices(name) {
            let rest = &source[at + name.len()..];
            let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\''));
            let end = |c: char| quote.map_or(c.is_whitespace() || c == '>', |quote| c == quote);
            let rest = &rest[quote.map_or(0, char::len_utf8)..];
            out.extend(rest.split(end).next().map(|address| (how, address.to_string())));
        }
    }
    for line in source.lines().map(str::trim_start).filter(|line| line.starts_with('[')) {
        let address = line.split_once("]:").and_then(|(_, rest)| rest.split_whitespace().next());
        let address = address.map(|to| to.trim_start_matches('<').trim_end_matches('>'));
        out.extend(address.map(|address| (How::Links, address.to_string())));
    }
    out
}

/// The blocks that can show another file. The page finds the one of a [`part_at`] by the same list.
fn is_part(node: &Node) -> bool {
    matches!(node.kind.as_str(), "image" | "diagram" | "chart" | "embed")
}

/// How the page's address names the block with this number, which no heading's name can be.
fn part_at(number: usize) -> String {
    format!("~{number}")
}

fn parts_in(node: &Node) -> usize {
    usize::from(is_part(node)) + node.content.iter().map(parts_in).sum::<usize>()
}

/// The other files that a document shows or links to, each with the heading that it is under. What it
/// shows is at its own block, and a link at the heading.
fn uses(doc: &Node, path: &str) -> Vec<Use> {
    fn look(
        node: &Node,
        path: &str,
        slugs: &mut Slugs,
        under: &mut Option<Place>,
        seen: &mut (usize, Vec<Use>),
        out: &mut Vec<Use>,
    ) {
        if let Some(at) = slugs.see(node) {
            let words = text(node).trim().to_string();
            *under = Some(Place { at, words }).filter(|place| !place.words.is_empty());
        }
        let part = is_part(node).then(|| part_at(seen.0));
        seen.0 += usize::from(part.is_some());
        let mut found: Vec<(How, String)> = Vec::new();
        for link in node.marks.iter().filter(|mark| mark.kind == "link") {
            let href = link.attrs.as_ref().and_then(|attrs| attrs.get("href")?.as_str());
            found.extend(href.map(|href| (How::Links, href.to_string())));
        }
        match node.kind.as_str() {
            "image" | "diagram" | "chart" | "embed" => {
                found.push((How::Shows, attr(node, "src").into()));
            }
            "rawBlock" | "rawInline" => found.extend(written(attr(node, "source"))),
            _ => {}
        }
        for (how, address) in found {
            let Some(to) = link_target(path, &address) else { continue };
            let mut one = Use { how, place: under.clone(), ..to };
            let given = |name: &str| Some(attr(node, name)).filter(|text| !text.is_empty());
            if node.kind == "embed"
                && let Some(kind) = given("kind")
            {
                one.kind = Some(kind.into());
                one.view = given("view").map(str::to_string);
            }
            // The words of one link can be several texts.
            if seen.1.contains(&one) {
                continue;
            }
            seen.1.push(one.clone());
            if let Some(at) = &part {
                let words = one.place.take().map(|place| place.words).unwrap_or_default();
                one.place = Some(Place { at: at.clone(), words });
            }
            out.push(one);
        }
        for inside in &node.content {
            look(inside, path, slugs, under, seen, out);
        }
    }
    let mut out = Vec::new();
    look(doc, path, &mut Slugs::default(), &mut None, &mut Default::default(), &mut out);
    out
}

impl Canvas {
    /// A document as others see it, without open suggestions.
    fn parsed(&self, path: &str) -> anyhow::Result<Node> {
        let text = match self.docs.get(path) {
            Some(live) => live.markdown(Suggestions::Original)?,
            None => {
                let text = read(&self.docs.workspace.resolve_real(path)?)?;
                text.ok_or_else(|| anyhow::anyhow!("There is no document at {path}"))?
            }
        };
        anyhow::ensure!(!has_conflicts(&text), "{path} has both sides of a git merge in it");
        let parsed = doc_markdown::parse(&text);
        Ok(parsed.map_err(|_| anyhow::anyhow!("{path} cannot be read"))?.doc)
    }

    pub(crate) async fn embedded(
        &self,
        engine: &Arc<Engine>,
        request: &EmbedRequest,
    ) -> Result<EmbedView, ToolError> {
        let failed = |why: String| ToolError::new(why);
        let (width, height) = (request.width as f32, request.height as f32);
        if !(width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0) {
            return Err(failed("The frame needs a width and a height.".into()));
        }
        let path = self.docs.workspace.document(&request.src).map_err(|e| failed(e.to_string()))?;
        let there = self.docs.workspace.resolve_real(&path).is_ok_and(|file| file.is_file());
        if !there {
            return Err(failed(format!("There is no document at {path}")));
        }
        // It stays open, so that the host hears of changes.
        let key = doc_key(KIND, &path);
        engine.docs.open(&key).await?;
        let doc = tokio::task::block_in_place(|| self.parsed(&path));
        let doc = doc.map_err(|e| failed(format!("{e:#}")))?;
        let (blocks, title) = match request.view.as_deref().filter(|view| !view.is_empty()) {
            Some(slug) => section(&doc, slug)
                .ok_or_else(|| failed(format!("{path} has no heading {slug} any more")))?,
            None => (&*doc.content, title(&self.docs.text(&path, Suggestions::Original), &path)),
        };
        let edge = (width.min(height) * 0.07).clamp(12.0, 48.0);
        let dark = request.theme.as_deref() == Some("dark");
        let svg = draw_in(blocks, dark, Frame { width, height, edge });
        let svg = svg.ok_or_else(|| failed(format!("{path} has no words yet")))?;
        Ok(EmbedView { svg, title, live: vec![key], ..EmbedView::default() })
    }

    /// The sections of a document. A document without headings is shown from its start.
    pub(crate) fn sections(&self, path: &str) -> Result<Vec<EmbedOption>, ToolError> {
        let failed = |why: String| ToolError::new(why);
        let path = self.docs.workspace.document(path).map_err(|e| failed(e.to_string()))?;
        let doc = tokio::task::block_in_place(|| self.parsed(&path));
        let doc = doc.map_err(|e| failed(format!("{e:#}")))?;
        let all = headings(&doc).into_iter();
        Ok(all.map(|(_, _, view, title)| EmbedOption { view, title }).collect())
    }

    /// What it shows and links to, from the file on disk.
    pub(crate) fn used_by(&self, path: &str) -> Option<Vec<Use>> {
        let text = read(&self.docs.workspace.resolve_real(path).ok()?).ok()??;
        Some(uses(&doc_markdown::parse(&text).ok()?.doc, path))
    }

    /// Put a part of another file at the end, and say where that is.
    pub(crate) async fn place_part(
        &self,
        engine: &Arc<Engine>,
        path: &str,
        block: &EmbedRef,
        drawn: &EmbedView,
    ) -> Result<String, ToolError> {
        let failed = |why: String| ToolError::new(format!("It was not placed: {why}."));
        let shared = engine.docs.open(&doc_key(KIND, path)).await?;
        let live: Option<Arc<Live>> = self.docs.get(path);
        let live = live.ok_or_else(|| failed("the document did not open".into()))?;
        if live.has_conflict() {
            return Err(failed("the document has both sides of a git merge in it".into()));
        }
        // A range is as tall as its rows need, and the others have the shape of a screen.
        let height = if block.kind == "sheet" && drawn.rows.is_some() { 320 } else { 414 };
        let embed = atom(
            "embed",
            json!({
                "src": as_address(&path_from(path, &block.src)),
                "kind": block.kind,
                "view": block.view.clone().unwrap_or_default(),
                "height": height,
            }),
        )?;
        let embed = with_new_ids(&embed);
        let is_watched =
            Claude { live: &live, presence: shared.awareness(), one_of: None }.is_watched();
        live.edit(origin::PERSON, |tr| place_after(tr, None, &embed, None, is_watched))
            .map_err(|e| failed(e.to_string()))?;
        let doc = self.parsed(path).map_err(|e| failed(format!("{e:#}")))?;
        Ok(parts_in(&doc).checked_sub(1).map(part_at).unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(text: &str) -> Node {
        doc_markdown::parse(text).unwrap().doc
    }

    #[test]
    fn headings_are_named_as_git_hosts_do() {
        let doc =
            parsed("# What it costs, now\n\n## Rent & *more*\n\n## Rent & more\n\n## Été_1\n");
        let slugs: Vec<_> = headings(&doc).into_iter().map(|(_, _, slug, _)| slug).collect();
        assert_eq!(slugs, ["what-it-costs-now", "rent--more", "rent--more-1", "été_1"]);
    }

    #[test]
    fn headings_that_are_no_sections_take_their_names_too() {
        let doc = parsed(
            "> ## Costs\n\n<h2 id=\"x\">Time <b>now</b></h2>\n\n## Costs\n\n## Time now\n\n## Cafe\u{301}[^a]\n\n[^a]: A note.\n",
        );
        let slugs: Vec<_> = headings(&doc).into_iter().map(|(_, _, slug, _)| slug).collect();
        assert_eq!(slugs, ["costs-1", "time-now-1", "cafe\u{301}1"]);
    }

    #[test]
    fn a_section_ends_at_the_next_heading_of_its_level() {
        let doc = parsed("# A\n\none\n\n## B\n\ntwo\n\n### C\n\nthree\n\n## D\n\nfour\n");
        let words = |slug| {
            let (blocks, title) = section(&doc, slug).unwrap();
            (title, blocks.iter().map(text).collect::<Vec<_>>().join(" "))
        };
        assert_eq!(words("b"), ("B".into(), "B two C three".into()));
        assert_eq!(words("a"), ("A".into(), "A one B two C three D four".into()));
        assert!(section(&doc, "gone").is_none());
    }

    #[test]
    fn every_way_to_use_a_file_is_found_with_its_heading() {
        let doc = parsed(
            "See [the **deck**](../launch.deck/) and [itself](#costs).\n\n## Costs\n\n\
             ![Plan](../sign-up/plan.png)\n\n:::embed{src=\"../unit costs.sheet\" kind=sheet view=\"Costs!A1:B9\"}\n:::\n\n\
             :::chart{src=../a.sheet/publish/x.csv}\n:::\n\n<p><a href='b.md'>B</a></p>\n\n[c]: c.md\n",
        );
        let said: Vec<_> = uses(&doc, "notes/a.md")
            .into_iter()
            .map(|one| {
                let place = one.place.map(|place| place.at).unwrap_or_default();
                (one.path, one.kind, one.view, one.how, place)
            })
            .collect();
        let costs = || "costs".to_string();
        assert_eq!(
            said,
            [
                ("launch.deck".into(), None, None, How::Links, String::new()),
                ("sign-up/plan.png".into(), None, None, How::Shows, part_at(0)),
                (
                    "unit costs.sheet".into(),
                    Some("sheet".into()),
                    Some("Costs!A1:B9".into()),
                    How::Shows,
                    part_at(1)
                ),
                ("a.sheet/publish/x.csv".into(), None, None, How::Shows, part_at(2)),
                ("notes/b.md".into(), None, None, How::Links, costs()),
                ("notes/c.md".into(), None, None, How::Links, costs()),
            ]
        );
    }
}
