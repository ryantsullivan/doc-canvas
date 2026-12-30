//! Every block has a short id, `bid`, so that tools can name it. Ids are not in the Markdown.

use doc_model::{Node, Result, Transform, Visit};
use rand::Rng;
use std::collections::HashSet;

pub fn new_block_id() -> String {
    let mut random = rand::rng();
    let digits: String =
        (0..5).map(|_| crate::sidecar::base36(random.random_range(0..256), 2)).collect();
    format!("b{}", &digits[..8])
}

/// Give every block that has no id, or that of another block, a new one. Gives whether there were any.
pub fn assign_block_ids(tr: &mut Transform) -> Result<bool> {
    let mut seen = HashSet::new();
    let mut missing = Vec::new();
    tr.doc.visit(|Visit { node, at, .. }| {
        let attrs = node.attrs();
        if attrs.has("bid")
            && (attrs.text("bid").is_empty() || !seen.insert(attrs.text("bid").to_owned()))
        {
            missing.push((at, attrs.clone()));
        }
        true
    });
    for (at, attrs) in &missing {
        let id = std::iter::repeat_with(new_block_id).find(|id| seen.insert(id.clone()));
        tr.set_attrs(*at, attrs.with("bid", id.into()))?;
    }
    Ok(!missing.is_empty())
}

/// The block with an id, and where it starts.
pub fn find_block<'a>(doc: &'a Node, id: &str) -> Option<(usize, &'a Node)> {
    let mut found = None;
    doc.visit(|Visit { node, at, .. }| {
        if found.is_none() && node.attrs().has("bid") && node.attrs().text("bid") == id {
            found = Some((at, node));
        }
        found.is_none()
    });
    found
}
