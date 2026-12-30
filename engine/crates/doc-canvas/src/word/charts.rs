//! The rows of the charts that Word draws. A chart is in the text as an object, so a number that somebody
//! changes with "Edit data" is no change of the text. Its name has a hash of the rows that were sent, and
//! what no longer fits is told with the rows as they are now.

use super::key::hash;
use super::read::{Named, Xml, attr, child, parse};
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

/// More rows than this are not told.
const ROWS: usize = 200;

/// A chart whose rows are others than those that were sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Changed {
    pub title: String,
    /// Its rows as they are now, as CSV.
    pub rows: String,
}

struct Column {
    name: String,
    along: Vec<String>,
    values: Vec<Option<f64>>,
}

/// The texts or numbers that a part of a chart keeps, by their places.
fn cells(node: Option<Xml>) -> Vec<Option<String>> {
    let Some(node) = node else { return Vec::new() };
    let points = node.descendants().filter(|node| node.has_tag_name_of("pt"));
    let points = points.filter_map(|point| {
        let at = attr(point, "idx")?.parse::<usize>().ok().filter(|at| *at < 100_000)?;
        Some((at, child(point, "v")?.text().unwrap_or_default().to_owned()))
    });
    let points: Vec<_> = points.collect();
    let count = node.descendants().find(|node| node.has_tag_name_of("ptCount"));
    let count = count.and_then(|node| attr(node, "val")?.parse().ok()).unwrap_or(0).min(100_000);
    let mut cells = vec![None; points.iter().map(|(at, _)| at + 1).max().unwrap_or(0).max(count)];
    for (at, text) in points {
        cells[at] = Some(text);
    }
    cells
}

/// A cell the same way, whichever program wrote it.
fn same(text: &str) -> String {
    text.trim().parse::<f64>().map_or_else(|_| text.trim().to_owned(), |number| number.to_string())
}

fn columns(chart: Xml) -> Vec<Column> {
    let mut seen = HashSet::new();
    let series = chart.descendants().filter(|node| node.has_tag_name_of("ser"));
    let columns = series.map(|series| {
        let of = |names: [&str; 2]| cells(names.iter().find_map(|name| child(series, name)));
        let name = cells(child(series, "tx")).into_iter().flatten().collect::<Vec<_>>().join(" ");
        let along = of(["cat", "xVal"]);
        let along = along.into_iter().map(|cell| same(&cell.unwrap_or_default())).collect();
        let values = of(["val", "yVal"]).into_iter();
        let values = values.map(|cell| cell?.trim().parse().ok().filter(|v: &f64| v.is_finite()));
        Column { name: name.trim().to_owned(), along, values: values.collect() }
    });
    // An area is there twice, once for its edge.
    columns.filter(|column| seen.insert(written(column))).collect()
}

fn written(column: &Column) -> String {
    let mut text = column.name.clone();
    for (at, value) in column.values.iter().enumerate() {
        // Other programs can round the last digits.
        let value = value.map_or_else(String::new, |value| format!("{value:.9e}"));
        let along = column.along.get(at).map_or("", |along| along);
        let _ = write!(text, "\n{along}\t{value}");
    }
    text
}

fn hash_of(columns: &[Column]) -> String {
    let mut all: Vec<String> = columns.iter().map(written).collect();
    all.sort_unstable();
    hash(&all.join("\n\n"), 8)
}

fn csv(columns: &[Column]) -> String {
    let cell = |text: &str| {
        if text.contains([',', '"', '\n']) {
            format!("\"{}\"", text.replace('"', "\"\""))
        } else {
            text.to_owned()
        }
    };
    let along = columns.first().map(|column| &column.along[..]).unwrap_or_default();
    let count = columns.iter().map(|column| column.values.len()).max().unwrap_or(0);
    let head = columns.iter().map(|column| cell(&column.name));
    let mut rows = vec![std::iter::once(String::new()).chain(head).collect::<Vec<_>>().join(",")];
    for at in 0..count.min(ROWS) {
        let values = columns.iter().map(|column| {
            let value = column.values.get(at).copied().flatten();
            value.map_or_else(String::new, |value| value.to_string())
        });
        let first = std::iter::once(cell(along.get(at).map_or("", |along| along)));
        rows.push(first.chain(values).collect::<Vec<_>>().join(","));
    }
    if count > ROWS {
        rows.push(format!("… and {} more rows", count - ROWS));
    }
    rows.join("\n")
}

const NAME: &str = "Chart ";
/// Between the number of a chart and its hash.
const MARK: &str = " · ";

/// Put the hashes of the rows into the names of the charts. `parts` has the texts of the parts by their paths.
pub fn stamp_charts(document: &str, parts: &HashMap<&str, &str>) -> String {
    let mut out = document.to_owned();
    for number in 1.. {
        let Some(chart) = parts.get(&*format!("word/charts/chart{number}.xml")) else { break };
        let Some(xml) = parse(chart) else { continue };
        let hash = hash_of(&columns(xml.root_element()));
        let old = format!(" name=\"{NAME}{number}\" descr=");
        out = out.replacen(&old, &format!(" name=\"{NAME}{number}{MARK}{hash}\" descr="), 1);
    }
    out
}

/// What the charts in the text say about the rows that were sent, with their relations.
pub fn sent(body: Xml) -> Vec<(String, String)> {
    let drawings = body.descendants().filter(|node| node.has_tag_name_of("drawing"));
    let sent = drawings.filter_map(|drawing| {
        let about = drawing.descendants().find(|node| node.has_tag_name_of("docPr"))?;
        let (number, hash) = attr(about, "name")?.strip_prefix(NAME)?.split_once(MARK)?;
        number.parse::<usize>().ok()?;
        let mut parts = drawing.descendants().filter(|node| node.has_tag_name_of("chart"));
        let id = parts.find_map(|chart| attr(chart, "id"))?;
        Some((id.to_owned(), hash.to_owned()))
    });
    sent.collect()
}

/// The chart, when its rows are others than those with this hash.
pub fn changed(chart: Xml, sent: &str) -> Option<Changed> {
    let columns = columns(chart);
    if columns.is_empty() || hash_of(&columns) == sent {
        return None;
    }
    let title = chart.descendants().find(|node| node.has_tag_name_of("title"));
    // Titles of the axes come after the one of the chart.
    let title = title.filter(|node| node.parent().is_some_and(|of| of.has_tag_name_of("chart")));
    let first = title.and_then(|title| title.descendants().find(|node| node.has_tag_name_of("p")));
    let texts = first.into_iter().flat_map(|para| para.descendants());
    let texts = texts.filter(|node| node.has_tag_name_of("t")).filter_map(|node| node.text());
    Some(Changed { title: texts.collect(), rows: csv(&columns) })
}
