//! `draw`, `edit_drawing` and `look`.

use super::blocks::{atom, place_after, with_new_ids};
use super::{Call, Mode, Page, Result, call_error, failed, refuse, suggestion, unknown_block};
use super::{answer, with_suggestion};
use crate::diagrams::{Drawing, file_of, is_id, revision, show, source_of};
use crate::pages::{Picture, Shown, draw};
use crate::workspace::{linked, read};
use canvas_engine::render::svg_to_png;
use canvas_engine::{Content, ToolError, ToolOutput};
use doc_live::{
    Range, Suggestion, find_block, list_suggestions, replace_blocks, revisable, settle_all,
};
use doc_markdown::{is_space, trim};
use doc_model::{Node, Transform, Visit};
use imagesize::ImageType;
use serde::Deserialize;
use serde_json::{Number, Value, json};
use std::sync::Arc;
use tokio::task::block_in_place;

#[derive(Deserialize)]
pub struct Draw {
    path: String,
    id: String,
    module: String,
    after: Option<String>,
    #[serde(flatten)]
    how: How,
}

#[derive(Deserialize)]
pub struct EditDrawing {
    path: String,
    id: String,
    find: String,
    replace: String,
    #[serde(flatten)]
    how: How,
}

/// What a new drawing says of itself, and how it goes in.
#[derive(Deserialize)]
struct How {
    alt: Option<String>,
    reason: Option<String>,
    mode: Option<Mode>,
}

impl How {
    fn alt(&self) -> Option<&str> {
        self.alt.as_deref().map(trim).filter(|alt| !alt.is_empty())
    }

    fn reason(&self) -> Option<&str> {
        self.reason.as_deref().filter(|reason| !trim(reason).is_empty())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    path: String,
    block_id: Option<String>,
    page: Option<usize>,
    theme: Option<String>,
}

/// Ends in one line end, so that it is the same as in its file.
fn module_text(source: &str) -> String {
    format!("{}\n", source.trim_end_matches(is_space))
}

/// The diagram with an id, and where it is. A block that is only there until the person agrees to
/// remove it is another one with that id; `is_removed` finds that.
fn find_diagram<'a>(doc: &'a Node, id: &str, is_removed: bool) -> Option<(usize, &'a Node)> {
    let mut found = None;
    doc.visit(|Visit { node, at, .. }| {
        let is_it = node.name() == "diagram" && node.attrs().text("id") == id;
        let kind = node.attrs().get("suggestion").map(|suggestion| &suggestion["kind"]);
        if found.is_none() && is_it && kind.is_some_and(|kind| kind == "delete") == is_removed {
            found = Some((at, node));
        }
        found.is_none()
    });
    found
}

/// What a block says of the suggestion that adds it, when that is Claude's.
fn own_suggestion(block: &Node) -> Option<&Value> {
    let suggestion = block.attrs().get("suggestion")?;
    (suggestion["kind"] == "insert" && suggestion["author"] == "claude").then_some(suggestion)
}

/// Refuse a diagram that has an open suggestion, unless Claude added it.
fn assert_free(doc: &Node, at: usize, diagram: &Node) -> doc_live::Result<()> {
    if own_suggestion(diagram).is_none() {
        revisable(doc, Range { from: at, to: at + diagram.size() })?;
    }
    Ok(())
}

fn no_module() -> ToolError {
    ToolError::new("This diagram has no module beside the doc, so there is nothing to draw.")
}

impl Call<'_> {
    pub async fn draw(&self, args: Draw) -> Result<ToolOutput> {
        if !is_id(&args.id) {
            return refuse(
                "A diagram id is lower-case letters, digits and dashes, up to 48 characters (like \
                 \"signup-flow\").",
            );
        }
        if trim(&args.module).is_empty() {
            return refuse("module is the diagram source: a React module.");
        }
        let (id, source) = (&*args.id, module_text(&args.module));
        let page = self.editable(&args.path).await?;
        let diagrams = &self.canvas.diagrams;
        let _changing = diagrams.change(&page.path, id).await;
        let node = page.node()?;
        if let Some((at, diagram)) = find_diagram(&node, id, false) {
            return self.redraw(&page, at, diagram, &source, &args.how);
        }
        if find_diagram(&node, id, true).is_some() {
            return refuse(format!(
                "Diagram {id} has an open suggestion to remove it. Use another id, or wait for the \
                 person to decide."
            ));
        }
        if self.canvas.charts.is_reserved(&page.path, id) {
            return refuse(format!(
                "The person is turning a Mermaid chart into diagram {id}. Use another id."
            ));
        }
        let drawing = self.drawing(&source)?;
        let mode = page.decide(true, args.how.mode)?;
        let after = args.after.as_deref().filter(|after| !after.is_empty() && *after != "end");
        if let Some(after) = after.filter(|after| find_block(&node, after).is_none()) {
            return refuse(unknown_block(after));
        }
        // The files of an earlier drawing with this id stay as they are: the history can have them, or
        // the copy of someone else.
        let file = match diagrams.module(&page.path, id).map_err(failed)? {
            Some(other) if other != source => format!("{id}.{}", revision(&source)),
            _ => id.to_owned(),
        };
        diagrams.write(&page.path, &file, &source, &drawing).map_err(failed)?;
        let block = with_new_ids(&atom(
            "diagram",
            json!({
                "id": id,
                "alt": args.how.alt().unwrap_or(&drawing.title),
                "src": source_of(&self.canvas.docs.workspace, &page.path, &file),
            }),
        )?);
        let by = (mode == Mode::Suggest).then(|| {
            suggestion(
                args.how.reason.as_deref().filter(|r| !r.is_empty()).unwrap_or("Added a diagram"),
            )
        });
        page.change(by.as_ref(), |tr| {
            // The person can have changed the document while it was drawn.
            if let Some(after) = after.filter(|after| find_block(&tr.doc, after).is_none()) {
                let message =
                    format!("Block {after} was removed while the diagram was being drawn.");
                return Err(doc_live::Error::Call(message));
            }
            place_after(tr, after, &block, by.as_ref(), page.claude().is_watched())
        })?;
        show(&page.live, &file, &source, &drawing);
        Ok(drawn(&page, &block, &drawing, by.as_ref(), "Drew"))
    }

    pub async fn edit_drawing(&self, args: EditDrawing) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        if args.find.is_empty() {
            return refuse("find is an exact passage of the module to replace.");
        }
        let id = &*args.id;
        let diagrams = &self.canvas.diagrams;
        let _changing = diagrams.change(&page.path, id).await;
        let node = page.node()?;
        let Some((at, diagram)) = find_diagram(&node, id, false) else {
            return refuse(format!("{} has no diagram with id {id}.", page.path));
        };
        let Some(source) = self.module_of(&page, diagram)? else {
            return refuse(format!(
                "The module for diagram {id} is missing. Draw it again with draw and the same id."
            ));
        };
        let Some((before, after)) = source.split_once(&*args.find) else {
            return refuse(
                "That passage is not in the module. Read it again with read_doc and the diagram block \
                 id, or redraw it with draw.",
            );
        };
        // It can overlap itself.
        if source.rfind(&*args.find) != Some(before.len()) {
            return refuse(
                "That passage appears more than once. Include more of the lines around it.",
            );
        }
        let source = module_text(&format!("{before}{}{after}", args.replace));
        self.redraw(&page, at, diagram, &source, &args.how)
    }

    pub async fn look(&self, args: Look) -> Result<ToolOutput> {
        let page = self.page(&args.path).await?;
        let node = page.node()?;
        let theme = args.theme.as_deref().unwrap_or("light");
        let Some(id) = args.block_id else {
            return self.look_at_pages(&page, node, args.page.unwrap_or(1), theme);
        };
        let Some((_, block)) = find_block(&node, &id) else { return refuse(unknown_block(&id)) };
        let diagrams = &self.canvas.diagrams;
        let drawing = match block.name() {
            "diagram" => {
                let source = self.module_of(&page, block)?.ok_or_else(no_module)?;
                let drawing = block_in_place(|| diagrams.draw(&source, None));
                if !drawing.ok {
                    let problems = drawing.problems();
                    return refuse(format!("The diagram does not build:\n{problems}"));
                }
                drawing
            }
            "chart" => Arc::new(self.chart_of(&page, block)?),
            name => {
                return refuse(format!(
                    "look draws diagram and chart blocks, or the whole page without a blockId; this one is a {name}."
                ));
            }
        };
        let png = block_in_place(|| diagrams.png(&drawing.svg, theme, &self.engine.fonts));
        let mut summary = json!({
            "path": page.path, "blockId": id,
            "width": drawing.width, "height": drawing.height,
        });
        if !drawing.issues.is_empty() {
            let issues: Vec<_> = drawing.issues.iter().map(|issue| &*issue.message).collect();
            summary["issues"] = json!(issues);
        }
        if !drawing.notes.is_empty() {
            summary["notes"] = json!(drawing.notes);
        }
        let content = vec![Content::Text(summary.to_string()), Content::Png(png.map_err(failed)?)];
        Ok(ToolOutput { content, structured: None })
    }

    /// The pages of the document from one on, as a reader sees them when every open suggestion is accepted.
    fn look_at_pages(
        &self,
        page: &Page,
        node: Node,
        first: usize,
        theme: &str,
    ) -> Result<ToolOutput> {
        /// Each is a picture for Claude to read.
        const MOST: usize = 3;
        let open = list_suggestions(&node).len();
        let mut tr = Transform::new(node);
        settle_all(&mut tr, true, None).map_err(failed)?;
        let fonts = &self.engine.fonts;
        let drawn = block_in_place(|| {
            draw(&tr.doc, theme == "dark", fonts, &|block| self.shown(page, block, theme))
        });
        let count = drawn.sheets.len();
        if first == 0 || first > count {
            return refuse(format!("The doc has {count} page(s), and no page {first}."));
        }
        let last = (first + MOST - 1).min(count);
        let mut said = vec![if first == last {
            format!("Page {first} of {count}.")
        } else {
            format!("Pages {first} to {last} of {count}.")
        }];
        if last < count {
            said.push(format!("See more with page: {}.", last + 1));
        }
        if open > 0 {
            said.push(format!("Drawn as if the {open} open suggestion(s) were accepted."));
        }
        if !drawn.missing.is_empty() {
            let some: String = drawn.missing.chars().take(12).collect();
            said.push(format!("Not drawn here, but on the page: {some}"));
        }
        let mut pictures = Vec::new();
        for (number, sheet) in (1..=count).zip(&drawn.sheets).take(last).skip(first - 1) {
            let shows: Vec<_> =
                sheet.shows.iter().map(|(id, kind)| format!("{kind} {id}")).collect();
            if !shows.is_empty() {
                said.push(format!("On page {number}: {}.", shows.join(", ")));
            }
            said.push(format!("Page {number} is {:.0}% full.", sheet.full.min(1.0) * 100.0));
            let png = block_in_place(|| svg_to_png(&sheet.svg, fonts, 1.1));
            pictures.push(Content::Png(png.map_err(failed)?));
        }
        let mut content = vec![Content::Text(said.join(" "))];
        content.extend(pictures);
        Ok(ToolOutput { content, structured: None })
    }

    /// What a block that is drawn shows on the page.
    fn shown(&self, page: &Page, block: &Node, theme: &str) -> Shown {
        let text = |name: &str| block.attrs().text(name).to_owned();
        let named = |what: &str, name: String| {
            Shown::Words(if name.is_empty() { what.into() } else { format!("{what}: {name}") })
        };
        let drawing = match block.name() {
            "diagram" => self.module_of(page, block).ok().flatten().map(|source| {
                let drawing = self.canvas.diagrams.draw(&source, None);
                if drawing.ok { Ok(drawing) } else { Err(()) }
            }),
            "chart" => Some(self.chart_of(page, block).map(Arc::new).map_err(|_| ())),
            "blockMath" => return Shown::Words(text("latex")),
            "embed" if !text("kind").is_empty() => {
                return named(&format!("Part of a {} file", text("kind")), text("src"));
            }
            "embed" => return named("Embedded page", text("title")),
            _ => {
                let picture = self.picture(page, &text("src"));
                return picture.map_or_else(|| named("Picture", text("alt")), Shown::Picture);
            }
        };
        let picture = drawing.and_then(|drawing| {
            let drawing = drawing.ok()?;
            let size = |size: &Option<Number>| Some(size.as_ref()?.as_f64()? as f32);
            Some(Picture {
                mime: "image/svg+xml",
                data: self.canvas.diagrams.themed(&drawing.svg, theme).ok()?.into_bytes(),
                width: size(&drawing.width)?,
                height: size(&drawing.height)?,
            })
        });
        let what = if block.name() == "chart" { "A chart" } else { "A diagram" };
        picture.map_or_else(
            || named(&format!("{what} that does not draw"), text("alt")),
            Shown::Picture,
        )
    }

    /// A picture in the repository. One of the web is not fetched.
    fn picture(&self, page: &Page, address: &str) -> Option<Picture> {
        /// A larger one takes too long to draw.
        const MOST: u64 = 20_000_000;
        let plain = address.split(['?', '#']).next()?;
        let path = linked(&page.path, &crate::docs::decode(plain))?;
        let file = self.canvas.docs.workspace.servable(&path).ok()??;
        let is_small = file.metadata().is_ok_and(|about| about.len() <= MOST);
        let data = is_small.then(|| std::fs::read(&file).ok())??;
        let (mime, size) = match imagesize::image_type(&data) {
            Ok(kind) => {
                let mime = match kind {
                    ImageType::Png => "image/png",
                    ImageType::Jpeg => "image/jpeg",
                    ImageType::Gif => "image/gif",
                    ImageType::Webp => "image/webp",
                    _ => return None,
                };
                let size = imagesize::blob_size(&data).ok()?;
                (mime, (size.width as f32, size.height as f32))
            }
            Err(_) => ("image/svg+xml", svg_size(std::str::from_utf8(&data).ok()?)?),
        };
        Some(Picture { mime, data, width: size.0, height: size.1 })
    }

    pub(super) fn chart_of(&self, page: &Page, block: &Node) -> Result<Drawing> {
        let attrs = block.attrs();
        let csv = match attrs.text("src") {
            "" => None,
            // From the folder of the document, as in the page and in the exports.
            src => {
                let workspace = &self.canvas.docs.workspace;
                let file =
                    linked(&page.path, src).and_then(|path| workspace.servable(&path).ok()?);
                match file.map(|file| read(&file)).transpose().map_err(failed)?.flatten() {
                    Some(csv) => Some(csv),
                    None => return refuse(format!("The chart's data file {src} is missing.")),
                }
            }
        };
        let block = attrs.map().clone().into();
        let chart = block_in_place(|| self.canvas.diagrams.chart(&block, csv.as_deref()));
        let chart = chart.map_err(failed)?;
        if chart.svg.is_empty() {
            let issues: Vec<_> = chart.issues.iter().map(|issue| &*issue.message).collect();
            return refuse(issues.join("\n"));
        }
        Ok(chart)
    }

    fn module_of(&self, page: &Page, diagram: &Node) -> Result<Option<String>> {
        let file = file_of(&self.canvas.docs.workspace, &page.path, diagram.attrs().text("src"));
        let module = file.map(|file| self.canvas.diagrams.module(&page.path, file));
        Ok(module.transpose().map_err(failed)?.flatten())
    }

    /// What a module draws, when that is all right.
    fn drawing(&self, source: &str) -> Result<Arc<Drawing>> {
        let drawing = block_in_place(|| self.canvas.diagrams.draw(source, None));
        if drawing.ok {
            return Ok(drawing);
        }
        let problems = drawing.problems();
        refuse(format!(
            "The diagram did not build ({}), so nothing changed:\n{problems}",
            drawing.stage
        ))
    }

    fn redraw(
        &self,
        page: &Page,
        at: usize,
        diagram: &Node,
        source: &str,
        how: &How,
    ) -> Result<ToolOutput> {
        let id = diagram.attrs().text("id");
        // A drawing that Claude suggested, and that nobody decided about yet, is drawn again in place.
        let own = own_suggestion(diagram);
        let mode = match own {
            Some(_) => Mode::Suggest,
            None => page.decide(false, how.mode)?,
        };
        assert_free(&page.node()?, at, diagram).map_err(call_error)?;
        let reason = how.reason().or(own.map(|own| own["reason"].as_str().unwrap_or_default()));
        if mode == Mode::Suggest && reason.is_none() {
            return refuse("A suggestion needs a reason: one plain line shown in the margin.");
        }
        if self.module_of(page, diagram)?.as_deref() == Some(source) {
            let summary = json!({ "path": page.path, "changed": false });
            return Ok(answer(summary, "The diagram already reads that way; nothing changed."));
        }
        let drawing = self.drawing(source)?;
        let file = format!("{id}.{}", revision(source));
        self.canvas.diagrams.write(&page.path, &file, source, &drawing).map_err(failed)?;
        let src = source_of(&self.canvas.docs.workspace, &page.path, &file);
        let by = (mode == Mode::Suggest).then(|| {
            let new = suggestion(reason.unwrap_or_default());
            let id = own.and_then(|own| own["id"].as_str()).map(ToOwned::to_owned);
            Suggestion { id: id.unwrap_or(new.id), ..new }
        });
        let attrs = diagram.attrs().with("src", src.into());
        let attrs = match how.alt() {
            Some(alt) => attrs.with("alt", alt.into()),
            None => attrs,
        };
        let mut block = diagram.with_attrs(attrs);
        if by.is_some() && own.is_none() {
            block = with_new_ids(&block);
        }
        page.change(by.as_ref(), |tr| {
            // The person can have changed the document while it was drawn.
            let Some((at, now)) = find_diagram(&tr.doc, id, false) else {
                let message = format!("Diagram {id} was removed while it was being drawn.");
                return Err(doc_live::Error::Call(message));
            };
            let range = Range { from: at, to: at + now.size() };
            if own_suggestion(now).map(|own| &own["id"]) != own.map(|own| &own["id"]) {
                let message = "The person decided about that suggestion at the same moment. Read \
                               the page again, then try again.";
                return Err(doc_live::Error::Call(message.into()));
            }
            assert_free(&tr.doc, at, now)?;
            match &by {
                Some(by) if own.is_some() => {
                    let mut suggestion = own.cloned().unwrap_or_default();
                    suggestion["reason"] = by.reason.as_str().into();
                    Ok(tr.set_attrs(at, block.attrs().with("suggestion", suggestion))?)
                }
                Some(by) => {
                    replace_blocks(tr, range, std::slice::from_ref(&block), Some(by)).map(drop)
                }
                None => Ok(tr.set_attrs(at, block.attrs().clone())?),
            }
        })?;
        show(&page.live, &file, source, &drawing);
        Ok(drawn(page, &block, &drawing, by.as_ref(), "Redrew"))
    }
}

fn drawn(
    page: &Page,
    block: &Node,
    drawing: &Drawing,
    by: Option<&Suggestion>,
    verb: &str,
) -> ToolOutput {
    let id = block.attrs().text("id");
    let (width, height) = (&drawing.width, &drawing.height);
    let summary = json!({
        "path": page.path,
        "mode": if by.is_some() { Mode::Suggest } else { Mode::Direct }.name(),
        "id": id,
        "blockId": block.attrs().text("bid"),
        "width": width,
        "height": height,
        "labels": drawing.labels.len(),
    });
    let size = |size: &Option<serde_json::Number>| size.as_ref().map(ToString::to_string);
    let text = match by {
        Some(by) => format!("Suggested a drawing of {id} ({}).", by.id),
        None => format!(
            "{verb} {id} ({}×{}).",
            size(width).unwrap_or_default(),
            size(height).unwrap_or_default()
        ),
    };
    let advice = drawing.advice();
    let text = format!("{text} Call look with its block id to check labels and spacing.{advice}");
    answer(with_suggestion(summary, by), text)
}

/// The size that an SVG says it has.
fn svg_size(svg: &str) -> Option<(f32, f32)> {
    let start = svg.find("<svg")?;
    let tag = svg[start..].split('>').next()?;
    let attribute = |name: &str| {
        let name = format!("{name}=");
        let mut parts = tag.match_indices(&name);
        let is_whole = |at: usize| tag[..at].ends_with(|letter: char| letter.is_ascii_whitespace());
        let (at, found) = parts.find(|(at, _)| is_whole(*at))?;
        let value = &tag[at + found.len()..];
        let quote = value.chars().next().filter(|quote| matches!(quote, '"' | '\''))?;
        value[1..].split(quote).next()
    };
    let own = |name: &str| attribute(name)?.trim_end_matches("px").parse::<f32>().ok();
    let size = own("width").zip(own("height")).or_else(|| {
        let view = attribute("viewBox")?.split([' ', ',']).filter(|part| !part.is_empty());
        let view: Vec<f32> = view.map_while(|part| part.parse().ok()).collect();
        Some((*view.get(2)?, *view.get(3)?))
    })?;
    (size.0 > 0.0 && size.1 > 0.0).then_some(size)
}
