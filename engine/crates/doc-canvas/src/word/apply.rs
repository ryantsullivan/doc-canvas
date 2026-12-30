//! Making a change from Word in the document, as a suggestion.

use super::plan::{What, is_same_list};
use super::read::{Char, Look, OBJECT, Para};
use super::text::{Block, Letter, Open, align, gap, letters, textblocks};
use doc_live::{
    Range, Result, Suggestion, find_block, replace_blocks, replace_inline, suggest_delete,
    suggest_insert_blocks, suggest_replace,
};
use doc_model::{Fragment, Mark, Node, Transform};
use serde_json::{Value, json};

/// What became of a change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Done {
    Made,
    /// The document has it already.
    Known,
    /// The text around it is another one now.
    Lost,
}

pub fn apply(tr: &mut Transform, paras: &[Para], what: &What, by: &Suggestion) -> Result<Done> {
    match what {
        What::Words { para, chars } => change_words(tr, &paras[*para], chars, by),
        What::New(list) => add_paras(tr, paras, list, by),
        What::Gone(list) => remove_paras(tr, paras, list, by),
        What::Shape(list) => reshape(tr, paras, list, by),
    }
}

fn block_of<'a>(doc: &'a Node, para: &'a Para) -> Option<Block<'a>> {
    let bid = &para.key.as_ref()?.bid;
    let (at, node) = find_block(doc, bid)?;
    node.is_textblock().then_some(Block { bid, at, node })
}

/// The marks of a letter that say nothing of a suggestion.
fn marks_at(doc: &Node, letter: Option<&Letter>) -> Vec<Mark> {
    let node = letter.and_then(|letter| doc.node_at(letter.at));
    let marks = node.map_or(&[][..], Node::marks).iter();
    marks.filter(|mark| !mark.name().starts_with("suggestion")).cloned().collect()
}

/// The letters before and after a place in the file, in the document.
struct Beside<'a> {
    before: Option<(&'a Char, Vec<Mark>)>,
    after: Option<(&'a Char, Vec<Mark>)>,
}

impl<'a> Beside<'a> {
    fn new(
        doc: &Node,
        para: &'a [Char],
        letters: &[Letter],
        places: &[Option<usize>],
        at: &std::ops::Range<usize>,
    ) -> Self {
        let find = |at: usize| Some((&para[at], marks_at(doc, Some(&letters[places[at]?]))));
        Self {
            before: (0..at.start).rev().find_map(find),
            after: (at.end..para.len()).find_map(find),
        }
    }

    /// The marks for a new letter: the looks that Word gives it, where they differ from the text beside it.
    fn marks(&self, look: &Look, comments: &[Mark]) -> Result<Vec<Mark>> {
        let beside = self.before.as_ref().or(self.after.as_ref());
        let has = |name: &str| {
            beside.is_some_and(|(_, marks)| marks.iter().any(|mark| mark.name() == name))
        };
        let mut marks = comments.to_vec();
        for (name, is_on) in [
            ("bold", (|look| look.bold) as fn(&Look) -> bool),
            ("italic", |look| look.italic),
            ("strike", |look| look.strike),
            ("code", |look| look.code),
        ] {
            let is_same = beside.is_some_and(|(char, _)| is_on(&char.look) == is_on(look));
            if if is_same { has(name) } else { is_on(look) } {
                marks.push(Mark::new(name, None)?);
            }
        }
        let link = |side: &Option<(&Char, Vec<Mark>)>| {
            let (_, marks) = side.as_ref()?;
            marks.iter().find(|mark| mark.name() == "link").cloned()
        };
        if let Some(href) = &look.link {
            marks.push(Mark::new("link", json!({ "href": &**href }).as_object())?);
        } else if let Some(link) =
            link(&self.before).filter(|before| link(&self.after).as_ref() == Some(before))
        {
            marks.push(link);
        }
        Ok(marks)
    }

    /// The comments that go on over a place.
    fn comments(&self) -> Vec<Mark> {
        let (Some((_, before)), Some((_, after))) = (&self.before, &self.after) else {
            return Vec::new();
        };
        before
            .iter()
            .filter(|mark| mark.name() == "comment" && after.contains(mark))
            .cloned()
            .collect()
    }
}

/// New letters as nodes. Pictures and formulas are left out.
fn inline<'a>(
    chars: impl Iterator<Item = &'a Char>,
    beside: &Beside,
    comments: &[Mark],
) -> Result<Vec<Node>> {
    let mut nodes: Vec<Node> = Vec::new();
    let mut text = String::new();
    let mut look: Option<&Look> = None;
    let end = |text: &mut String, look: Option<&Look>, nodes: &mut Vec<Node>| -> Result<()> {
        if let (Some(look), false) = (look, text.is_empty()) {
            nodes.push(Node::from_text(text, beside.marks(look, comments)?));
        }
        text.clear();
        Ok(())
    };
    for char in chars.filter(|char| char.char != OBJECT) {
        if look != Some(&char.look) || char.char == '\n' {
            end(&mut text, look, &mut nodes)?;
        }
        look = Some(&char.look);
        match char.char {
            '\n' => nodes.push(Node::new("hardBreak", None, Fragment::default(), Vec::new())?),
            '\t' => text.push(' '),
            char => text.push(char),
        }
    }
    end(&mut text, look, &mut nodes)?;
    Ok(nodes)
}

fn change_words(
    tr: &mut Transform,
    para: &Para,
    at: &std::ops::Range<usize>,
    by: &Suggestion,
) -> Result<Done> {
    let Some(block) = block_of(&tr.doc, para) else { return Ok(Done::Lost) };
    let doc = letters(&block);
    let Some(places) = align(&para.chars, &doc) else { return Ok(Done::Lost) };
    if para.is_code {
        let is_same = (0..doc.len()).all(|at| places.contains(&Some(at)))
            && para.chars.iter().zip(&places).all(|(char, at)| at.is_some() || char.state.is_new());
        if !is_same || block.node.attrs().get("suggestion").is_some_and(|open| !open.is_null()) {
            return Ok(Done::Lost);
        }
        let now = para.chars.iter().filter(|char| !char.state.is_gone());
        let now: String = now.map(|char| char.char).filter(|char| *char != OBJECT).collect();
        let now = if now.is_empty() { Vec::new() } else { vec![Node::from_text(&now, Vec::new())] };
        let range = Range { from: block.at + 1, to: block.end() - 1 };
        let changes = replace_inline(tr, range, &Fragment::from_nodes(now), Some(by))?;
        return Ok(if changes > 0 { Done::Made } else { Done::Known });
    }
    let is = |at: &usize| &para.chars[*at].state;
    let gone: Vec<usize> = at.clone().filter(|at| is(at).is_gone()).collect();
    let there: Vec<Letter> = gone.iter().filter_map(|at| Some(doc[places[*at]?])).collect();
    let new = at.clone().filter(|at| is(at).is_new() && places[*at].is_none());
    let new: Vec<&Char> = new.map(|at| &para.chars[at]).collect();
    if !there.is_empty() && there.len() != gone.len() {
        return Ok(Done::Lost);
    }
    let left: Vec<Letter> =
        there.iter().filter(|letter| letter.open == Open::No).copied().collect();
    if left.is_empty() && new.is_empty() {
        return Ok(Done::Known);
    }
    let (from, to) = match (there.first(), there.last()) {
        (Some(first), Some(last)) => {
            let between = doc.iter().filter(|letter| letter.at >= first.at && letter.at < last.at);
            let is_whole = between.into_iter().all(|letter| {
                letter.open == Open::New || there.iter().any(|gone| gone.at == letter.at)
            });
            if !is_whole {
                return Ok(Done::Lost);
            }
            (first.at, last.end())
        }
        _ => match gap(&places, &para.chars, &doc, at.start, &block) {
            Some(place) => (place, place),
            None => return Ok(Done::Lost),
        },
    };
    let beside = Beside::new(&tr.doc, &para.chars, &doc, &places, at);
    let comments = match there.first() {
        Some(first) => {
            let marks = marks_at(&tr.doc, Some(first)).into_iter();
            marks.filter(|mark| mark.name() == "comment").collect()
        }
        None => beside.comments(),
    };
    let nodes = inline(new.into_iter(), &beside, &comments)?;
    if nodes.is_empty() && left.is_empty() {
        return Ok(Done::Lost);
    }
    let nodes = Fragment::from_nodes(nodes);
    suggest_replace(tr, from, to, &nodes, by)?;
    Ok(Done::Made)
}

fn remove_paras(
    tr: &mut Transform,
    paras: &[Para],
    list: &[usize],
    by: &Suggestion,
) -> Result<Done> {
    let mut ranges = Vec::new();
    let mut is_there = false;
    for para in list.iter().map(|at| &paras[*at]) {
        let Some(block) = block_of(&tr.doc, para) else { continue };
        is_there = true;
        let doc = letters(&block);
        let Some(places) = align(&para.chars, &doc) else { return Ok(Done::Lost) };
        // Words that were written since must not go with it.
        let is_known = |at: usize| places.contains(&Some(at)) || doc[at].char == OBJECT;
        if (0..doc.len()).any(|at| doc[at].open == Open::No && !is_known(at)) {
            return Ok(Done::Lost);
        }
        if doc.iter().any(|letter| letter.open == Open::No) {
            ranges.push((block.at, block.end()));
        }
    }
    if ranges.is_empty() {
        return Ok(if is_there || list.iter().all(|at| paras[*at].key.is_some()) {
            Done::Known
        } else {
            Done::Lost
        });
    }
    for (from, to) in ranges.into_iter().rev() {
        suggest_delete(tr, from, to, by)?;
    }
    Ok(Done::Made)
}

fn is_item(node: &Node) -> bool {
    matches!(node.name(), "listItem" | "taskItem")
}

fn is_list(node: &Node) -> bool {
    matches!(node.name(), "bulletList" | "orderedList" | "taskList")
}

fn paragraph(para: &Para) -> Result<Node> {
    let content = Fragment::from_nodes(inline(
        para.chars.iter(),
        &Beside { before: None, after: None },
        &[],
    )?);
    let level = json!({ "level": para.heading });
    match para.heading {
        0 => Ok(Node::new("paragraph", None, content, Vec::new())?),
        _ => Ok(Node::new("heading", level.as_object(), content, Vec::new())?),
    }
}

fn item(para: &Para, kind: &str) -> Result<Node> {
    let para = Para { heading: 0, ..para.clone() };
    Ok(Node::new(kind, None, paragraph(&para)?.into(), Vec::new())?)
}

/// New paragraphs as blocks, with those of a list in one.
fn blocks(paras: &[&Para]) -> Result<Vec<Node>> {
    let mut blocks = Vec::new();
    for run in paras.chunk_by(|one, next| is_same_list(one.list, next.list)) {
        let Some(list) = run[0].list else {
            for para in run {
                blocks.push(paragraph(para)?);
            }
            continue;
        };
        let items = run.iter().map(|para| item(para, "listItem")).collect::<Result<Vec<_>>>()?;
        let kind = if list.is_ordered { "orderedList" } else { "bulletList" };
        blocks.push(Node::new(kind, None, Fragment::from_nodes(items), Vec::new())?);
    }
    Ok(blocks)
}

/// The first or last block in the document that the paragraphs of the file next to a place know.
fn known<'a>(
    doc: &Node,
    paras: impl Iterator<Item = &'a Para>,
) -> Option<(usize, usize, &'a Para)> {
    paras.into_iter().find_map(|para| {
        let (at, node) = find_block(doc, &para.key.as_ref()?.bid)?;
        Some((at, at + node.size(), para))
    })
}

fn add_paras(tr: &mut Transform, paras: &[Para], list: &[usize], by: &Suggestion) -> Result<Done> {
    let new: Vec<&Para> = list.iter().map(|at| &paras[*at]).collect();
    let has_words = |para: &&Para| {
        para.chars.iter().any(|char| char.char != OBJECT && !char.char.is_whitespace())
    };
    if !new.iter().any(has_words) {
        return Ok(Done::Lost);
    }
    let mut new: Vec<&Para> = new.into_iter().filter(has_words).collect();
    let cell = new[0].cell;
    let before = known(&tr.doc, paras[..list[0]].iter().rev());
    let after = known(&tr.doc, paras[list[list.len() - 1] + 1..].iter());
    let start = before.as_ref().map_or(0, |(_, end, _)| *end);
    let end = after.as_ref().map_or(tr.doc.content().size(), |(at, ..)| *at);
    if is_there(&tr.doc, &(start..end), &new) {
        return Ok(Done::Known);
    }
    let Some((at, end, beside)) = before else {
        let Some((at, _, beside)) = after else { return Ok(Done::Lost) };
        // Before everything else, and not in the block that comes next.
        let at = tr.doc.resolve(at)?;
        let at = if cell.is_some() && cell == beside.cell || at.depth() == 0 {
            at.at
        } else {
            at.before(1)
        };
        suggest_insert_blocks(tr, at, &Fragment::from_nodes(blocks(&new)?), by)?;
        return Ok(Done::Made);
    };
    let place = tr.doc.resolve(at)?;
    let mut depth = place.depth();
    let mut end = end;
    let is_same_cell = cell == beside.cell;
    if !is_same_cell {
        // After the table, or after the one in this cell.
        while depth > 0 && place.node(depth).name() != "table" {
            depth -= 1;
        }
        if depth == 0 || cell.is_some() {
            return Ok(Done::Lost);
        }
        end = place.after(depth);
        depth -= 1;
    } else if cell.is_some() {
        let paras = new.iter().map(|para| paragraph(&Para { heading: 0, ..(*para).clone() }));
        let paras = paras.collect::<Result<Vec<_>>>()?;
        suggest_insert_blocks(tr, end, &Fragment::from_nodes(paras), by)?;
        return Ok(Done::Made);
    }
    // More items for the list that it comes after. Those of a task list have no number or dot in Word.
    let is_task = place.node(depth).name() == "taskItem" && place.index(depth) == 0;
    let is_item_of = |para: &Para| {
        para.list.is_some()
            || is_task
                && para.heading == 0
                && !para.indent.is_empty()
                && para.indent == beside.indent
    };
    if is_same_cell && is_item(place.node(depth)) && is_item_of(new[0]) {
        let levels = beside.list.map_or(0, |list| list.level);
        let up = levels.saturating_sub(new[0].list.map_or(0, |list| list.level));
        for _ in 0..up {
            if depth >= 4 && is_item(place.node(depth - 2)) {
                depth -= 2;
            }
        }
        let kind = place.node(depth).name();
        let count = new.iter().take_while(|para| is_item_of(para)).count();
        let items = new.drain(..count).map(|para| item(para, kind)).collect::<Result<Vec<_>>>()?;
        let first = tr.mapping.len();
        end = place.after(depth);
        suggest_insert_blocks(tr, end, &Fragment::from_nodes(items), by)?;
        if new.is_empty() {
            return Ok(Done::Made);
        }
        depth -= 1;
        end = tr.mapping.after_since(first, place.after(depth));
        depth -= 1;
    }
    // Out of what the next block is not in, unless Word shows the new text inside too.
    let next = after.map(|(at, ..)| at);
    while depth > 0 {
        let around = place.node(depth);
        let inside = place.start(depth)..place.after(depth);
        let is_inside = next.is_some_and(|next| inside.contains(&next));
        // A paragraph among the items belongs to the item before it.
        let is_among =
            is_item(around) && next.is_some_and(|next| place.shared_depth(next) >= depth - 1);
        let is_framed = !is_item(around) && !is_list(around) && new[0].is_framed;
        if is_inside || is_among || is_framed {
            break;
        }
        end = end.max(place.after(depth));
        depth -= 1;
    }
    suggest_insert_blocks(tr, end, &Fragment::from_nodes(blocks(&new)?), by)?;
    Ok(Done::Made)
}

/// Whether a part of the document has all these paragraphs already, one after another.
fn is_there(doc: &Node, part: &std::ops::Range<usize>, new: &[&Para]) -> bool {
    let text = |chars: &mut dyn Iterator<Item = char>| -> String {
        let text: String = chars.filter(|char| *char != OBJECT).collect();
        text.trim().into()
    };
    let new: Vec<String> =
        new.iter().map(|para| text(&mut para.chars.iter().map(|char| char.char))).collect();
    let there = textblocks(doc).into_iter().filter(|block| part.contains(&block.at));
    let shown = there.map(|block| {
        let letters = letters(&block).into_iter().filter(|letter| letter.open != Open::Gone);
        text(&mut letters.map(|letter| letter.char))
    });
    let shown: Vec<String> = shown.filter(|text| !text.is_empty()).collect();
    shown.windows(new.len()).any(|there| there == new)
}

fn reshape(tr: &mut Transform, paras: &[Para], list: &[usize], by: &Suggestion) -> Result<Done> {
    let doc = tr.doc.clone();
    let all = textblocks(&doc);
    let found = list.iter().filter_map(|at| paras[*at].key.as_ref());
    let found: Vec<usize> =
        found.filter_map(|key| all.iter().position(|block| block.bid == key.bid)).collect();
    let is_next = |pair: &[usize]| pair[1] == pair[0] + 1;
    let keys = list.iter().filter(|at| paras[**at].key.is_some()).count();
    if found.is_empty() || found.len() != keys || !found.windows(2).all(is_next) {
        return Ok(Done::Lost);
    }
    let olds = &all[found[0]..=found[found.len() - 1]];
    if olds.iter().any(|block| block.node.name() == "codeBlock") {
        return Ok(Done::Lost);
    }
    // The letters of all of them, one after another.
    let chars: Vec<Char> = list.iter().flat_map(|at| paras[*at].chars.iter().cloned()).collect();
    let doc_letters: Vec<Letter> = olds.iter().flat_map(letters).collect();
    if doc_letters.iter().any(|letter| letter.open != Open::No) {
        return Ok(Done::Lost);
    }
    let Some(places) = align(&chars, &doc_letters) else { return Ok(Done::Lost) };
    let is_known = |at: usize| places.contains(&Some(at)) || doc_letters[at].char == OBJECT;
    let is_same = (0..doc_letters.len()).all(is_known)
        && chars
            .iter()
            .zip(&places)
            .all(|(char, place)| place.is_some() || char.state.is_new() || char.char == OBJECT);
    if !is_same {
        return Ok(Done::Lost);
    }

    // What is in each paragraph now.
    let mut now: Vec<(usize, Vec<Node>)> = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    let mut first = None;
    let (mut start, mut next) = (0, 0);
    for at in list {
        let para = &paras[*at];
        // An empty line that goes says nothing of what it is joined with.
        if para.key.is_some() || !para.chars.is_empty() {
            first = first.or(Some(*at));
        }
        let mut place = start;
        while place < start + para.chars.len() {
            let is_new = chars[place].state.is_new();
            let same = |other: &&Char| other.state.is_new() == is_new;
            let stop =
                place + chars[place..start + para.chars.len()].iter().take_while(same).count();
            if is_new {
                let beside = Beside::new(&doc, &chars, &doc_letters, &places, &(place..stop));
                nodes.extend(inline(chars[place..stop].iter(), &beside, &beside.comments())?);
            } else {
                for at in place..stop {
                    let Some(letter) = places[at] else { continue };
                    // With the pictures before it, which read another way in Word.
                    for letter in &doc_letters[next.min(letter)..=letter] {
                        if letter.char == OBJECT
                            || letter.at == doc_letters[places[at].unwrap_or(0)].at
                                && !chars[at].state.is_gone()
                        {
                            let node = doc.resolve(letter.at)?;
                            let from = node.parent_offset();
                            nodes.extend(
                                node.parent()
                                    .content()
                                    .cut(from, from + letter.end() - letter.at)
                                    .nodes()
                                    .iter()
                                    .cloned(),
                            );
                        }
                    }
                    next = letter + 1;
                }
            }
            place = stop;
        }
        start += para.chars.len();
        if !para.end.is_gone() || Some(at) == list.last() {
            now.push((first.take().unwrap_or(*at), std::mem::take(&mut nodes)));
        }
    }
    if let (Some((_, last)), true) = (now.last_mut(), next < doc_letters.len()) {
        for letter in doc_letters[next..].iter().filter(|letter| letter.char == OBJECT) {
            last.extend(doc.node_at(letter.at).cloned());
        }
    }

    let block_for = |at: usize, nodes: Vec<Node>| -> Result<Node> {
        let content = Fragment::from_nodes(joined(nodes));
        let old =
            paras[at].key.as_ref().and_then(|key| olds.iter().find(|block| block.bid == key.bid));
        let kind =
            old.map(|block| block.node.with_attrs(block.node.attrs().with("bid", Value::Null)));
        let kind =
            kind.map_or_else(|| paragraph(&Para { chars: Vec::new(), ..paras[at].clone() }), Ok)?;
        Ok(kind.with_content(content))
    };
    let new =
        now.into_iter().map(|(at, nodes)| block_for(at, nodes)).collect::<Result<Vec<_>>>()?;

    let (first, last) = (doc.resolve(olds[0].at)?, doc.resolve(olds[olds.len() - 1].at)?);
    let depth = first.depth();
    if depth == last.depth() && first.has_same_parent(&last) && !is_item(first.parent()) {
        let range = Range { from: olds[0].at, to: olds[olds.len() - 1].end() };
        replace_blocks(tr, range, &new, Some(by))?;
        return Ok(Done::Made);
    }
    // Items of one list, by their first paragraphs.
    let is_first = |block: &Block| {
        doc.resolve(block.at)
            .is_ok_and(|at| at.depth() == depth && is_item(at.parent()) && at.index(depth) == 0)
    };
    if !olds.iter().all(is_first) || first.start(depth - 1) != last.start(depth - 1) {
        return Ok(Done::Lost);
    }
    let range = Range { from: first.before(depth), to: last.after(depth) };
    let kind = first.parent().with_attrs(first.parent().attrs().with("bid", Value::Null));
    let count = new.len();
    let rest: Vec<Node> = last.parent().children()[1..].to_vec();
    let items = new.into_iter().enumerate().map(|(at, block)| {
        let mut inside = vec![block];
        if at + 1 == count {
            inside.extend(rest.iter().cloned());
        }
        kind.with_content(Fragment::from_nodes(inside))
    });
    let items: Vec<Node> = items.collect();
    replace_blocks(tr, range, &items, Some(by))?;
    Ok(Done::Made)
}

/// Letters with the same marks as one text.
fn joined(nodes: Vec<Node>) -> Vec<Node> {
    let mut joined: Vec<Node> = Vec::new();
    for run in
        nodes.chunk_by(|one, next| one.is_text() && next.is_text() && one.marks() == next.marks())
    {
        if run.len() == 1 {
            joined.push(run[0].clone());
        } else {
            let text: String = run.iter().map(Node::text).collect();
            joined.push(Node::from_text(&text, run[0].marks().to_vec()));
        }
    }
    joined
}
