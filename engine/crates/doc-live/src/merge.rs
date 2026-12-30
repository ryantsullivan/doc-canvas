//! Changes of the file on disk, merged into the live document, one block at a time.

use crate::Result;
use crate::diff::{Hunk, Prefer, hunks, matches_from_ends};
use crate::sidecar::{Author, AuthorKind, Suggestion};
use crate::suggest::{suggest_delete, suggest_insert_blocks};
use crate::tracking::carry_over;
use doc_markdown::{self as json, Suggestions, parse, serialize};
use doc_model::{Fragment, Node, Transform};
use std::cmp::Reverse;
use std::ops::Range;

#[derive(Clone, Debug)]
pub struct Merged {
    pub doc: Node,
    pub frontmatter: Option<String>,
    /// One for each place that both sides changed. What is on disk there is a suggestion.
    pub conflicts: Vec<Suggestion>,
}

/// A part of the blocks between two that all three versions have.
struct Region {
    base: Range<usize>,
    live: Range<usize>,
    disk: Range<usize>,
}

impl Region {
    fn has(&self, hunk: &Hunk) -> bool {
        if hunk.old.is_empty() {
            hunk.old.start >= self.base.start && hunk.old.start <= self.base.end
        } else {
            hunk.old.start < self.base.end && hunk.old.end > self.base.start
        }
    }
}

struct Change {
    from: usize,
    to: usize,
    blocks: Range<usize>,
    is_conflict: bool,
    /// Blocks of the live document that were moved: these go here as they are.
    moved: Option<Fragment>,
}

/// Merge the file on disk into the live document. `base` is the file as it was last read or written.
/// Blocks that only the disk changed are taken from it. Where both sides changed the same blocks, the
/// live ones stay, with those on disk as a suggestion; `new_id` and `now` are for that.
pub fn merge_from_disk(
    live: &Node,
    live_frontmatter: Option<&str>,
    base: &str,
    disk: &str,
    now: &str,
    mut new_id: impl FnMut() -> String,
) -> Result<Merged> {
    let (base, disk) = (parse(base)?, parse(disk)?);
    let base_keys: Vec<_> = base.doc.content.iter().map(key).collect();
    let disk_keys: Vec<_> = disk.doc.content.iter().map(key).collect();
    let live_keys: Vec<_> = live.children().iter().map(|node| key(&node.to_json())).collect();
    // Where each live block starts, and the end.
    let mut starts: Vec<_> = live.content().with_offsets().map(|(start, _)| start).collect();
    starts.push(live.content().size());

    let live_pairs = matches_from_ends(&base_keys, &live_keys, Prefer::Old);
    let disk_pairs = matches_from_ends(&base_keys, &disk_keys, Prefer::Old);
    let mut in_live = vec![None; base_keys.len()];
    live_pairs.iter().for_each(|(base, live)| in_live[*base] = Some(*live));
    let sizes = (base_keys.len(), live_keys.len(), disk_keys.len());
    let regions = regions(&disk_pairs, &in_live, sizes);

    // Where a change on disk goes when the live document still has the blocks that it is about.
    let clean = |hunk: &Hunk| -> Option<(usize, usize)> {
        let Range { start, end } = hunk.old;
        if start < end {
            let first = in_live[start]?;
            let is_same = (start..end).all(|index| in_live[index] == Some(first + index - start));
            return is_same.then(|| (starts[first], starts[first + end - start]));
        }
        let before = start.checked_sub(1).and_then(|before| in_live[before]);
        let after = in_live.get(start).copied().flatten();
        let at = before.map(|before| before + 1).or(after)?;
        Some((starts[at], starts[at]))
    };
    let mut conflicted: Vec<usize> = Vec::new();
    let mut waiting = Vec::new();
    for hunk in hunks(&disk_pairs, base_keys.len(), disk_keys.len()) {
        let region = regions.iter().position(|region| region.has(&hunk));
        let is_conflicted = region.is_some_and(|region| conflicted.contains(&region));
        match (clean(&hunk), region) {
            (Some(at), _) if !is_conflicted => waiting.push((hunk, at)),
            (_, Some(region)) if !is_conflicted => conflicted.push(region),
            _ => {}
        }
    }
    let mut changes = Vec::new();
    for region in conflicted.iter().map(|index| &regions[*index]) {
        if live_keys[region.live.clone()] != disk_keys[region.disk.clone()] {
            changes.push(Change {
                from: starts[region.live.start],
                to: starts[region.live.end],
                blocks: region.disk.clone(),
                is_conflict: true,
                moved: None,
            });
        }
    }
    for (hunk, (from, to)) in waiting {
        if !conflicted.iter().any(|index| regions[*index].has(&hunk)) {
            changes.push(Change { from, to, blocks: hunk.new, is_conflict: false, moved: None });
        }
    }
    // Blocks that are gone from one place and are new in another were moved: they go there as they are,
    // with their open suggestions and comments.
    for index in 0..changes.len() {
        let Change { from, to, ref blocks, is_conflict, ref moved } = changes[index];
        if is_conflict || !blocks.is_empty() || moved.is_some() {
            continue;
        }
        let live_blocks =
            starts.binary_search(&from).unwrap_or(0)..starts.binary_search(&to).unwrap_or(0);
        let place = changes.iter().position(|change| {
            let is_free = !change.is_conflict && change.moved.is_none() && change.from == change.to;
            is_free && disk_keys[change.blocks.clone()] == live_keys[live_blocks.clone()]
        });
        if let Some(place) = place {
            changes[place].moved = Some(live.slice(from, to)?.content);
            changes[index].moved = Some(Fragment::default());
        }
    }
    changes.sort_by_key(|change| Reverse((change.from, change.to)));

    let mut tr = Transform::new(live.clone());
    let mut conflicts = Vec::new();
    for Change { from, to, blocks, is_conflict, moved } in changes {
        if let Some(moved) = moved {
            tr.replace_with(from, to, moved)?;
            continue;
        }
        let nodes = disk.doc.content[blocks].iter().map(Node::from_json);
        let nodes = Fragment::from_nodes(nodes.collect::<doc_model::Result<_>>()?);
        if !is_conflict {
            // The open suggestions and comments in these blocks go with them, or both versions stay.
            let doc = |content: Fragment| live.with_content(content);
            if let Some(next) =
                carry_over(&doc(live.slice(from, to)?.content), &doc(nodes.clone()))?
            {
                tr.replace_with(from, to, next.content().clone())?;
                continue;
            }
        }
        let by = Suggestion {
            id: new_id(),
            author: Author { kind: AuthorKind::Disk, name: "Changed outside the canvas".into() },
            reason: "The file was changed outside the canvas too, in the same place".into(),
            created_at: now.into(),
        };
        if to > from {
            suggest_delete(&mut tr, from, to, &by)?;
        }
        if !nodes.is_empty() {
            let at = tr.mapping.after(to);
            suggest_insert_blocks(&mut tr, at, &nodes, &by)?;
        }
        conflicts.push(by);
    }
    let is_taken =
        disk.frontmatter != base.frontmatter && live_frontmatter == base.frontmatter.as_deref();
    let doc = if tr.doc.children().is_empty() { Node::empty_doc() } else { tr.doc };
    let frontmatter = if is_taken { disk.frontmatter } else { live_frontmatter.map(Into::into) };
    Ok(Merged { doc, frontmatter, conflicts })
}

/// What makes a block the same: its Markdown.
fn key(block: &json::Node) -> String {
    serialize(std::slice::from_ref(block), None, Suggestions::Original)
}

/// The parts between blocks that all three versions have.
fn regions(
    disk_pairs: &[(usize, usize)],
    in_live: &[Option<usize>],
    sizes: (usize, usize, usize),
) -> Vec<Region> {
    let mut regions = Vec::new();
    let mut next = (0, 0, 0);
    let kept = disk_pairs.iter().filter_map(|(base, disk)| Some((*base, in_live[*base]?, *disk)));
    for (base, live, disk) in kept.chain([sizes]) {
        if base > next.0 || live > next.1 || disk > next.2 {
            regions.push(Region { base: next.0..base, live: next.1..live, disk: next.2..disk });
        }
        next = (base + 1, live + 1, disk + 1);
    }
    regions
}
