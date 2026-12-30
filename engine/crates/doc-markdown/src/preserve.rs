//! Saving without restyling.

use crate::js::is_line_end;
use crate::node::Node;
use crate::parse::{normalise, parse};
use crate::serialize::{Suggestions, serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::ops::Range;
use std::sync::Arc;

/// The texts whose layout is remembered.
const MAX_LAYOUTS: usize = 32;
/// The blocks whose text is remembered.
const MAX_TEXTS: usize = 20_000;
/// The most pairs of blocks to compare; beyond that, the file is written in the canonical style.
const MAX_PAIRS: usize = 4_000_000;

/// Where the blocks of a text are.
struct Layout {
    frontmatter: Option<String>,
    /// Where the body starts: after the frontmatter, or 0. `None` when that is not clear.
    body_start: Option<usize>,
    blocks: Vec<Placed>,
}

struct Placed {
    /// The block in the canonical style.
    key: Arc<str>,
    range: Option<Range<usize>>,
}

/// Writes documents, keeping the original text of every top-level block that nobody changed.
///
/// The canonical writer settles style (`-` bullets, `*` emphasis, fenced code), so a file written by
/// hand in another style would otherwise be restyled from top to bottom on its first save: a noisy
/// diff that the person never asked for. Instead, a block whose canonical text is the same as an
/// original block's keeps that block's exact source, along with the blank lines around it. Only the
/// blocks that changed are written in the canonical style.
///
/// The result must mean exactly what the canonical text means. Every place where written text meets
/// text that it was not next to before is read back and compared; when a check fails, the whole
/// result is compared, and when that fails too, the canonical text is written. So this never changes
/// what a document says, only how much of its original text survives.
///
/// It remembers recent texts and blocks, so a save after a save has little to do.
#[derive(Default)]
pub struct Preserver {
    /// The oldest first.
    layouts: VecDeque<(String, Arc<Layout>)>,
    texts: HashMap<(Suggestions, String), Arc<str>>,
}

impl Preserver {
    /// The Markdown to write for a document. `base` is the file as it was last read or written.
    pub fn write(
        &mut self,
        base: Option<&str>,
        content: &[Node],
        frontmatter: Option<&str>,
        suggestions: Suggestions,
    ) -> String {
        let canonical = serialize(content, frontmatter, suggestions);
        match base {
            None | Some("" | "\0") => canonical,
            Some(base) if base == canonical => canonical,
            Some(base) => {
                self.merge(base, content, frontmatter, &canonical, suggestions).unwrap_or(canonical)
            }
        }
    }

    fn remember(&mut self, text: String, layout: Layout) -> Arc<Layout> {
        let layout = Arc::new(layout);
        self.layouts.retain(|(other, _)| *other != text);
        self.layouts.push_back((text, layout.clone()));
        if self.layouts.len() > MAX_LAYOUTS {
            self.layouts.pop_front();
        }
        layout
    }

    /// The canonical text of one block.
    fn block_text(&mut self, block: &Node, suggestions: Suggestions) -> Arc<str> {
        let json = if block.attr("bid").is_some() {
            // Block ids do not change the Markdown.
            let mut block = block.clone();
            block.attrs.iter_mut().for_each(|attrs| {
                attrs.insert("bid".into(), Value::Null);
            });
            serde_json::to_string(&block)
        } else {
            serde_json::to_string(block)
        };
        let key = (suggestions, json.unwrap_or_default());
        if let Some(text) = self.texts.get(&key) {
            return text.clone();
        }
        let text = serialize(std::slice::from_ref(block), None, suggestions);
        let text: Arc<str> = text.trim_end_matches('\n').into();
        if self.texts.len() > MAX_TEXTS {
            self.texts.clear();
        }
        self.texts.insert(key, text.clone());
        text
    }

    fn layout_of(&mut self, text: &str) -> Option<Arc<Layout>> {
        if let Some((_, layout)) = self.layouts.iter().find(|(other, _)| other == text) {
            return Some(layout.clone());
        }
        let parsed = parse(text).ok()?;
        let blocks = parsed.doc.content.iter().zip(parsed.ranges).map(|(block, range)| Placed {
            key: self.block_text(block, Suggestions::Original),
            range,
        });
        let layout = Layout {
            blocks: blocks.collect(),
            body_start: if parsed.frontmatter.is_some() { frontmatter_end(text) } else { Some(0) },
            frontmatter: parsed.frontmatter,
        };
        Some(self.remember(text.into(), layout))
    }

    /// The result, or `None` when only the canonical text will do.
    fn merge(
        &mut self,
        base: &str,
        blocks: &[Node],
        frontmatter: Option<&str>,
        canonical: &str,
        suggestions: Suggestions,
    ) -> Option<String> {
        let source = normalise(base);
        let old = self.layout_of(&source)?;
        let old_body_start = old.body_start?;
        // Some blocks write nothing: an empty paragraph, and one that is only proposed.
        let keys = blocks.iter().map(|block| self.block_text(block, suggestions));
        let keys: Vec<_> = keys.filter(|key| !key.is_empty()).collect();
        let matches = align(&old.blocks, &keys)?;
        if matches.iter().all(Option::is_none) {
            return None;
        }
        let range = |index: usize| old.blocks[index].range.clone().unwrap_or_default();
        let count = keys.len();

        // Before the first block: the frontmatter (its original text when it did not change) and
        // the gap.
        let keeps_first_gap = matches[0] == Some(0);
        let same_frontmatter = frontmatter == old.frontmatter.as_deref();
        let mut out = String::with_capacity(canonical.len());
        match frontmatter {
            Some(_) if same_frontmatter => {
                out += &source[..old_body_start];
                out += if keeps_first_gap { &source[old_body_start..range(0).start] } else { "\n" };
            }
            Some(_) => {
                out += serialize(&[], frontmatter, Suggestions::Original).trim_end_matches('\n');
                out += "\n\n";
            }
            None if keeps_first_gap && same_frontmatter => out += &source[..range(0).start],
            None => {}
        }
        let body_start = if frontmatter.is_some() { frontmatter_end(&out).unwrap_or(0) } else { 0 };

        // Build the text, noting where each block lands and which joins are new.
        let mut ranges: Vec<Range<usize>> = Vec::with_capacity(count);
        let mut fresh = Vec::new();
        for (index, matched) in matches.iter().enumerate() {
            if index > 0 {
                // Between two original neighbours, keep the original gap; anywhere else, one blank
                // line.
                match (matches[index - 1], matched) {
                    (Some(previous), Some(matched)) if *matched == previous + 1 => {
                        out += &source[range(previous).end..range(*matched).start];
                    }
                    _ => {
                        out += "\n\n";
                        fresh.push(index);
                    }
                }
            } else if !keeps_first_gap {
                fresh.push(0);
            }
            let from = out.len();
            out += matched.map_or(&*keys[index], |matched| &source[range(matched)]);
            ranges.push(from..out.len());
        }
        let last = matches[count - 1].filter(|last| *last == old.blocks.len() - 1);
        match last.map(|last| &source[range(last).end..]) {
            // The end of the file stays as it is, also when it has no line end, or when a block that
            // nothing closes, such as a fence, reaches to it.
            Some(rest) => out += rest,
            None => {
                out.push('\n');
                fresh.push(count - 1);
            }
        }

        // Check every new join: the blocks on either side must read back as themselves.
        let is_right = fresh.iter().all(|index| {
            let first = index.saturating_sub(1);
            let last = (index + 1).min(count - 1);
            let Ok(back) = parse(&format!("{}\n", &out[ranges[first].start..ranges[last].end]))
            else {
                return false;
            };
            let back = back.doc.content.iter().map(|block| self.block_text(block, suggestions));
            back.eq(keys[first..=last].iter().cloned())
        });
        // Some blocks act at a distance: the definition of a link or footnote changes text anywhere
        // else, and a new or removed frontmatter changes how the first lines read. Then, and
        // whenever a join failed its check, the whole text is compared.
        let mut is_kept = vec![false; old.blocks.len()];
        matches.iter().flatten().for_each(|index| is_kept[*index] = true);
        let is_far_reaching = !same_frontmatter
            || matches.iter().zip(&keys).any(|(old, key)| old.is_none() && has_definition(key))
            || is_kept.iter().zip(&old.blocks).any(|(kept, old)| !kept && has_definition(&old.key));
        if !is_right || is_far_reaching {
            let whole = parse(&out).ok()?;
            let back = serialize(&whole.doc.content, whole.frontmatter.as_deref(), suggestions);
            if back != canonical {
                return None;
            }
        }
        let placed = |(key, range)| Placed { key, range: Some(range) };
        let layout = Layout {
            frontmatter: frontmatter.map(Into::into),
            body_start: Some(body_start),
            blocks: keys.into_iter().zip(ranges).map(placed).collect(),
        };
        self.remember(out.clone(), layout);
        Some(out)
    }
}

/// Which old block each new block is, if any: the common start and end first (an edit usually
/// touches one block), then the longest common run of what is left between them. `None` when there is
/// too much left.
fn align(old: &[Placed], new: &[Arc<str>]) -> Option<Vec<Option<usize>>> {
    let same = |i: usize, j: usize| old[i].range.is_some() && old[i].key == new[j];
    let mut matches = vec![None; new.len()];
    let shortest = old.len().min(new.len());
    let head = (0..shortest).take_while(|at| same(*at, *at)).count();
    let is_tail = |back: &usize| same(old.len() - 1 - back, new.len() - 1 - back);
    let tail = (0..shortest - head).take_while(is_tail).count();
    for (at, matched) in matches.iter_mut().enumerate() {
        if at < head {
            *matched = Some(at);
        } else if at >= new.len() - tail {
            *matched = Some(at + old.len() - new.len());
        }
    }

    let rows = old.len() - head - tail;
    let columns = new.len() - head - tail;
    if rows * columns > MAX_PAIRS {
        return None;
    }
    // The length of the longest common run from each pair on.
    let width = columns + 1;
    let mut longest = vec![0_u32; (rows + 1) * width];
    for i in (0..rows).rev() {
        for j in (0..columns).rev() {
            longest[i * width + j] = if same(head + i, head + j) {
                longest[(i + 1) * width + j + 1] + 1
            } else {
                longest[(i + 1) * width + j].max(longest[i * width + j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < rows && j < columns {
        if same(head + i, head + j) {
            matches[head + j] = Some(head + i);
            i += 1;
            j += 1;
        } else if longest[(i + 1) * width + j] >= longest[i * width + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    Some(matches)
}

/// Where the frontmatter that `text` starts with ends, with its last line.
fn frontmatter_end(text: &str) -> Option<usize> {
    let mut at = "---\n".len();
    let mut rest = text.strip_prefix("---\n")?;
    loop {
        let (line, next) =
            rest.split_once('\n').map_or((rest, None), |(line, next)| (line, Some(next)));
        let end = at + line.len() + usize::from(next.is_some());
        if line.trim_end_matches([' ', '\t']) == "---" {
            return Some(end);
        }
        at = end;
        rest = next?;
    }
}

/// Whether a line starts with `[label]:`.
fn has_definition(text: &str) -> bool {
    let is_definition = |rest: &str| {
        let label = rest.trim_start_matches(' ');
        let Some(label) = label.strip_prefix('[') else { return false };
        rest.len() - label.len() <= 4
            && label.find(']').is_some_and(|end| end > 0 && label[end..].starts_with("]:"))
    };
    let after_line = text.char_indices().filter(|(_, char)| is_line_end(*char));
    is_definition(text)
        || after_line.into_iter().any(|(at, char)| is_definition(&text[at + char.len_utf8()..]))
}
