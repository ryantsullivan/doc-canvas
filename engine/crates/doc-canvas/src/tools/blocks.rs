//! `add_block`, and placing blocks.

use super::{
    Call, Mode, OneOrMore, Result, answer, call_error, failed, refuse, suggestion, unknown_block,
    with_suggestion,
};
use crate::workspace::read;
use canvas_engine::{ToolError, ToolOutput};
use doc_live::{Suggestion, blocks_from_markdown, find_block, new_block_id, suggest_insert_blocks};
use doc_markdown::trim;
use doc_model::{Fragment, Node, Transform};
use serde::Deserialize;
use serde_json::{Value, json};

const CHARTS: [&str; 6] = ["bar", "line", "area", "scatter", "pie", "stacked-bar"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddBlock {
    path: String,
    after: Option<String>,
    kind: String,
    markdown: Option<String>,
    rows: Option<String>,
    src: Option<String>,
    chart_type: Option<String>,
    x: Option<String>,
    y: Option<OneOrMore>,
    title: Option<String>,
    subtitle: Option<String>,
    highlight: Option<String>,
    notes: Option<String>,
    lines: Option<String>,
    zones: Option<String>,
    html: Option<String>,
    canvas: Option<String>,
    view: Option<String>,
    height: Option<i64>,
    reason: Option<String>,
    mode: Option<Mode>,
}

/// The nodes that make a kind of block, one of which its Markdown must give, and how to write it.
/// Any will do for a kind that is not here.
fn kind(name: &str) -> Option<(&'static [&'static str], &'static str)> {
    Some(match name {
        "table" => {
            (&["table"], "A table is | a | b | rows with a |---|---| line under the header.")
        }
        "callout" => (
            &["callout"],
            "A callout is > [!NOTE] (or TIP, IMPORTANT, WARNING, CAUTION) with > lines under it.",
        ),
        "code" => (&["codeBlock"], "A code block is fenced with ``` and a language."),
        "math" => (&["blockMath"], "Math is LaTeX between $$ lines."),
        "list" => (
            &["bulletList", "orderedList", "taskList"],
            "A list is lines starting with -, 1. or - [ ].",
        ),
        "quote" => (&["blockquote"], "A quote is lines starting with >."),
        "image" => (&["image"], "An image is ![alt text](path)."),
        _ => return None,
    })
}

/// A block that holds nothing.
pub fn atom(name: &str, attrs: Value) -> Result<Node> {
    Node::new(name, attrs.as_object(), Fragment::default(), Vec::new()).map_err(failed)
}

/// A clip without one would change in the document each time that it is published again.
const CLIP_VERSION: &str = "A clip needs view, the published version to show, such as v1. The folder published/ of the clip lists them.";

impl Call<'_> {
    pub async fn add_block(&self, args: AddBlock) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        let name = &*args.kind;
        let blocks = match name {
            "chart" => vec![self.chart(&args)?],
            "embed" => vec![self.embed(&args)?],
            _ => blocks_of_kind(name, args.markdown.as_deref().unwrap_or_default())?,
        };
        let blocks: Vec<_> = blocks.iter().map(with_new_ids).collect();
        let mode = page.decide(true, args.mode)?;
        let reason = args.reason.filter(|reason| !reason.is_empty());
        let by = (mode == Mode::Suggest)
            .then(|| suggestion(&reason.unwrap_or_else(|| format!("Added a {name}"))));
        let after = args.after.filter(|after| !after.is_empty() && after != "end");
        page.change(by.as_ref(), |tr| {
            let mut after = after.as_deref();
            for block in &blocks {
                place_after(tr, after, block, by.as_ref(), page.claude().is_watched())?;
                after = Some(block.attrs().text("bid"));
            }
            Ok(())
        })?;
        let ids: Vec<_> = blocks.iter().map(|block| block.attrs().text("bid")).collect();
        let summary = json!({ "path": page.path, "mode": mode.name(), "blockIds": ids });
        let text = match &by {
            Some(by) => format!("Suggested a new {name} ({}).", by.id),
            None => format!("Added a {name}."),
        };
        // The chart is there either way: a file with its data can come later.
        let problem = match &blocks[..] {
            [chart] if name == "chart" => match self.chart_of(&page, chart) {
                Ok(drawing) => drawing.problems(),
                Err(error) => error.to_string(),
            },
            _ => String::new(),
        };
        let text = if problem.is_empty() { text } else { format!("{text}\n{problem}") };
        Ok(answer(with_suggestion(summary, by.as_ref()), text))
    }

    fn chart(&self, args: &AddBlock) -> Result<Node> {
        let given = |text: &Option<String>| text.clone().filter(|text| !text.is_empty());
        let (rows, src) = (given(&args.rows), given(&args.src));
        let workspace = &self.canvas.docs.workspace;
        let (csv, data, src) = match (rows, src) {
            (_, Some(src)) => {
                let file = workspace.resolve_real(&src);
                let file = file.map_err(|error| ToolError::new(error.to_string()))?;
                let Some(csv) = read(&file).map_err(failed)? else {
                    return refuse(format!("There is no file at {src}."));
                };
                let document = self.path(&args.path)?;
                (csv, String::new(), path_from(&document, &workspace.name(&file)))
            }
            (Some(rows), None) => (rows.clone(), trim(&rows).to_owned(), String::new()),
            (None, None) => {
                return refuse("A chart needs rows (CSV text) or src (a CSV file in the repo).");
            }
        };
        let header = csv.lines().find(|line| !trim(line).is_empty()).unwrap_or_default();
        let unquoted = |name: &str| {
            let name = trim(name);
            let name = name.strip_prefix('"').unwrap_or(name);
            name.strip_suffix('"').unwrap_or(name).to_owned()
        };
        let header: Vec<_> = header.split(',').map(unquoted).collect();
        let x = given(&args.x);
        let y = match args.y.clone() {
            Some(OneOrMore::One(names)) => names.split(',').map(|name| trim(name).into()).collect(),
            Some(OneOrMore::More(names)) => names,
            None => Vec::new(),
        };
        let y: Vec<String> = y.into_iter().filter(|name| !name.is_empty()).collect();
        if let Some(name) = x.iter().chain(&y).find(|name| !header.contains(name)) {
            return refuse(format!(
                "The data has no column \"{name}\". Columns: {}.",
                header.join(", ")
            ));
        }
        let chart = args.chart_type.as_deref().unwrap_or(CHARTS[0]);
        if !CHARTS.contains(&chart) {
            return refuse(format!("chartType is one of {}.", CHARTS.join(", ")));
        }
        let y = if y.is_empty() { header[1..].join(",") } else { y.join(",") };
        atom(
            "chart",
            json!({
                "kind": chart,
                "src": src,
                "data": data,
                "x": x.unwrap_or_else(|| header[0].clone()),
                "y": y,
                "title": args.title.clone().unwrap_or_default(),
                "subtitle": args.subtitle.clone().unwrap_or_default(),
                "highlight": args.highlight.clone().unwrap_or_default(),
                "notes": args.notes.clone().unwrap_or_default(),
                "lines": args.lines.clone().unwrap_or_default(),
                "zones": args.zones.clone().unwrap_or_default(),
            }),
        )
    }

    fn embed(&self, args: &AddBlock) -> Result<Node> {
        let html = args.html.as_deref().unwrap_or_default();
        let given = args.src.as_deref().unwrap_or_default();
        if html.is_empty() && given.is_empty() {
            return refuse("An embed needs html or src.");
        }
        let canvas = args.canvas.as_deref().unwrap_or_default();
        let is_https = given.get(..8).is_some_and(|start| start.eq_ignore_ascii_case("https://"));
        let src = if !canvas.is_empty() {
            if !html.is_empty() || given.is_empty() {
                return refuse("An embed with canvas needs src, the path of its file in the repo.");
            }
            if canvas == "motion" && args.view.as_deref().unwrap_or_default().is_empty() {
                return refuse(CLIP_VERSION);
            }
            let workspace = &self.canvas.docs.workspace;
            let file = workspace.resolve(given).map_err(|e| ToolError::new(e.to_string()))?;
            as_address(&path_from(&self.path(&args.path)?, &workspace.name(&file)))
        } else if !given.is_empty() && !is_https {
            return refuse("An embed src must be an https:// address.");
        } else if html.is_empty() {
            given.to_string()
        } else {
            String::new()
        };
        let view = args.view.as_deref().filter(|_| !canvas.is_empty());
        atom(
            "embed",
            json!({
                "html": html,
                "src": src,
                "kind": canvas,
                "view": view.unwrap_or_default(),
                "height": args.height.unwrap_or(360).clamp(80, 2000),
                "title": args.title.clone().unwrap_or_default(),
            }),
        )
    }
}

fn blocks_of_kind(name: &str, markdown: &str) -> Result<Vec<Node>> {
    if trim(markdown).is_empty() {
        return refuse(format!(
            "A {name} block needs markdown: the block as it reads in the file."
        ));
    }
    let blocks = blocks_from_markdown(markdown, None).map_err(call_error)?.nodes().to_vec();
    if let Some((nodes, hint)) = kind(name)
        && !blocks.iter().any(|block| nodes.contains(&block.name()))
    {
        let mut found: Vec<_> = Vec::new();
        for block in &blocks {
            if !found.contains(&block.name()) {
                found.push(block.name());
            }
        }
        let found = if found.is_empty() { "nothing".into() } else { found.join(", ") };
        return refuse(format!(
            "That markdown does not read as a {name}; it gives {found}. {hint} Use kind \"markdown\" \
             for other blocks."
        ));
    }
    Ok(blocks)
}

/// A path as an address, where these four would mean something else.
pub fn as_address(path: &str) -> String {
    path.replace('%', "%25").replace('#', "%23").replace('?', "%3F").replace(':', "%3A")
}

/// A path in the repository as a document names it: from its own folder.
pub fn path_from(document: &str, path: &str) -> String {
    let folder: Vec<_> = document.split('/').collect();
    let folder = &folder[..folder.len() - 1];
    let parts: Vec<_> = path.split('/').collect();
    let same = folder.iter().zip(&parts).take_while(|(a, b)| a == b).count();
    let up = vec![".."; folder.len() - same];
    [&up[..], &parts[same..]].concat().join("/")
}

/// The same node, with a new id for every block in it.
pub fn with_new_ids(node: &Node) -> Node {
    let node = node.with_attrs(node.attrs().with("bid", new_block_id().into()));
    if node.kind().has_inline || node.is_leaf() {
        return node;
    }
    let children = node.children().iter().map(with_new_ids).collect();
    node.with_content(Fragment::from_nodes(children))
}

/// Put a block after another one, or at the end. `is_watched` says that someone has the page open.
pub fn place_after(
    tr: &mut Transform,
    id: Option<&str>,
    block: &Node,
    by: Option<&Suggestion>,
    is_watched: bool,
) -> doc_live::Result<()> {
    let refuse = |message: String| Err(doc_live::Error::Call(message));
    let Some(id) = id else {
        // An empty line at the end gives way, but not while the page is open: the person may be on
        // that line, about to write. The block goes above it then.
        let end = tr.doc.content().size();
        let blank = blank_line_at_end(&tr.doc).map_or(0, Node::size);
        if blank > 0 && by.is_none() && !is_watched {
            return Ok(tr.replace_with(end - blank, end, block.clone().into())?);
        }
        let end = end - blank;
        if !try_insert(tr, end, block, by)? {
            return refuse("That block cannot go at the end of this doc.".into());
        }
        return Ok(());
    };
    let Some((at, size)) = find_block(&tr.doc, id).map(|(at, node)| (at, node.size())) else {
        return refuse(unknown_block(id));
    };
    if try_insert(tr, at + size, block, by)? {
        return Ok(());
    }
    // It cannot be right there, such as a paragraph after an item of a list: go up until it can.
    let place = tr.doc.resolve(at)?;
    for depth in (1..=place.depth()).rev() {
        if try_insert(tr, place.after(depth), block, by)? {
            return Ok(());
        }
    }
    refuse(format!("A {} cannot go after block {id}.", block.name()))
}

pub fn blank_line_at_end(doc: &Node) -> Option<&Node> {
    doc.content().last().filter(|last| last.name() == "paragraph" && last.content().is_empty())
}

fn try_insert(
    tr: &mut Transform,
    at: usize,
    block: &Node,
    by: Option<&Suggestion>,
) -> doc_live::Result<bool> {
    let place = tr.doc.resolve(at)?;
    let index = place.index(place.depth());
    if !place.parent().can_replace(index, index, std::slice::from_ref(block)) {
        return Ok(false);
    }
    let block = Fragment::from(block.clone());
    match by {
        Some(by) => suggest_insert_blocks(tr, at, &block, by)?,
        None => tr.insert(at, block)?,
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_path_is_written_from_the_folder_of_the_document() {
        for (document, path, expected) in [
            ("a.md", "data/x.csv", "data/x.csv"),
            ("docs/a.md", "docs/x.csv", "x.csv"),
            ("docs/plans/a.md", "docs/data/x.csv", "../data/x.csv"),
        ] {
            assert_eq!(super::path_from(document, path), expected);
        }
    }
}
