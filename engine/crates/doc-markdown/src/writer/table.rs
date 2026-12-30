//! Lines up the cells of a table, like `markdown-table`.

use super::tree::Align;

/// The length of text in the units that JavaScript counts in.
fn width(cell: &str) -> usize {
    cell.encode_utf16().count()
}

pub fn table(mut rows: Vec<Vec<String>>, align: &[Option<Align>]) -> String {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    let align = |column: usize| align.get(column).copied().flatten();
    let mut widths = vec![0; columns];
    for row in &rows {
        for (cell, width_so_far) in row.iter().zip(&mut widths) {
            *width_so_far = width(cell).max(*width_so_far);
        }
    }
    let rule = widths.iter_mut().enumerate().map(|(column, width)| {
        let (before, after) = match align(column) {
            Some(Align::Center) => (":", ":"),
            Some(Align::Left) => (":", ""),
            Some(Align::Right) => ("", ":"),
            None => ("", ""),
        };
        let marks = before.len() + after.len();
        let dashes = width.saturating_sub(marks).max(1);
        *width = (*width).max(dashes + marks);
        format!("{before}{}{after}", "-".repeat(dashes))
    });
    let rule: Vec<_> = rule.collect();
    rows.insert(rows.len().min(1), rule);

    let mut lines = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        // The line under the first row has as many cells as that row.
        let cells = rows[if index == 1 { 0 } else { index }].len().max(1);
        let mut line = String::from("|");
        for column in 0..cells {
            let cell = row.get(column).map_or("", String::as_str);
            let space = widths.get(column).map_or(0, |full| full - width(cell));
            let (before, after) = match align(column) {
                Some(Align::Right) => (space, 0),
                Some(Align::Center) => (space.div_ceil(2), space / 2),
                _ => (0, space),
            };
            line.push(' ');
            line.push_str(&" ".repeat(before));
            line.push_str(cell);
            line.push_str(&" ".repeat(after));
            line.push_str(" |");
        }
        lines.push(line);
    }
    lines.join("\n")
}
