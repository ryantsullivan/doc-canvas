//! Whose part of a document a change is in, when several Claudes write in one. A passage is a heading with what
//! follows it, up to the next heading of any level, and is named by the heading's block id. What comes before
//! the first heading has an empty name.

use doc_model::Node;
use std::collections::{BTreeSet, HashMap, HashSet};

/// The blocks at the top, each with the passage that it is in.
fn blocks(doc: &Node) -> Vec<(&Node, &str)> {
    let mut passage = "";
    let blocks = doc.content().nodes().iter().map(|block| {
        if block.name() == "heading" {
            passage = block.attrs().text("bid");
        }
        (block, passage)
    });
    blocks.collect()
}

fn is_blank(block: &Node) -> bool {
    block.name() == "paragraph" && block.content().size() == 0
}

/// The passages that differ between two versions of a document, new ones too, and those that a block left or came
/// into. One that is only somewhere else now, as a whole, does not count, and neither do blank lines.
pub fn changed_passages(before: &Node, after: &Node) -> BTreeSet<String> {
    let (before, after) = (blocks(before), blocks(after));
    let changed = |these: &[(&Node, &str)], others: &[(&Node, &str)]| -> Vec<String> {
        let known: HashMap<&str, &(&Node, &str)> =
            others.iter().map(|other| (other.0.attrs().text("bid"), other)).collect();
        let differs = |this: &&(&Node, &str)| {
            !is_blank(this.0)
                && known.get(this.0.attrs().text("bid")).is_none_or(|other| *other != *this)
        };
        these.iter().filter(differs).map(|(_, at)| (*at).into()).collect()
    };
    changed(&before, &after).into_iter().chain(changed(&after, &before)).collect()
}

/// The ids of the blocks at the top that differ between two versions of a document.
pub(crate) fn changed_blocks(before: &Node, after: &Node) -> HashSet<String> {
    let changed = |these: &Node, others: &Node| -> Vec<String> {
        let id = |block: &Node| block.attrs().text("bid").to_owned();
        let known: HashMap<String, &Node> =
            others.content().nodes().iter().map(|block| (id(block), block)).collect();
        let nodes = these.content().nodes().iter();
        nodes.filter(|block| known.get(&id(block)) != Some(block)).map(id).collect()
    };
    changed(before, after).into_iter().chain(changed(after, before)).collect()
}

/// The words of the heading that names a passage.
pub fn passage_title(doc: &Node, passage: &str) -> Option<String> {
    let blocks = doc.content().nodes();
    let heading = blocks.iter().find(|block| {
        block.name() == "heading" && !passage.is_empty() && block.attrs().text("bid") == passage
    })?;
    Some(heading.all_text().trim().into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{assign_block_ids, find_quote, inline_from_markdown, move_blocks, replace_inline};
    use doc_model::Transform;

    fn doc(text: &str) -> Transform {
        let doc = Node::from_json(&doc_markdown::parse(text).unwrap().doc).unwrap();
        let mut tr = Transform::new(doc);
        assign_block_ids(&mut tr).unwrap();
        tr
    }

    fn titles(before: &Node, after: &Node) -> Vec<String> {
        let title = |id: &String| {
            passage_title(after, id).or_else(|| passage_title(before, id)).unwrap_or_default()
        };
        let mut titles: Vec<_> = changed_passages(before, after).iter().map(title).collect();
        titles.sort();
        titles
    }

    #[test]
    fn a_change_is_in_the_passages_whose_words_it_changes() {
        let mut tr = doc("Start.\n\n# A\n\nOne.\n\n## B\n\nTwo.\n\n# C\n\nThree.\n");
        let before = tr.doc.clone();
        assert!(changed_passages(&before, &before).is_empty());

        let mut replace = |old: &str, new: &str| {
            let range = find_quote(&tr.doc, old).unwrap();
            replace_inline(&mut tr, range, &inline_from_markdown(new).unwrap(), None).unwrap();
            tr.doc.clone()
        };
        assert_eq!(titles(&before, &replace("Two.", "2.")), ["B"]);
        assert_eq!(titles(&before, &replace("Start.", "Begin.")), ["", "B"]);
        assert_eq!(titles(&before, &replace("C", "D")), ["", "B", "D"]);

        // Moving a section changes no words.
        let mut tr = Transform::new(before.clone());
        let place = |text: &str| {
            let blocks = before.content().with_offsets();
            blocks.filter(|(_, block)| block.all_text() == text).map(|(at, _)| at).next().unwrap()
        };
        let range = crate::Range { from: place("C"), to: before.content().size() };
        move_blocks(&mut tr, range, place("A"), None).unwrap();
        assert_ne!(tr.doc, before);
        assert!(changed_passages(&before, &tr.doc).is_empty());

        // Moving words out of one does, and so does a heading that comes between them.
        let mut tr = Transform::new(before.clone());
        let range = crate::Range { from: place("Two."), to: place("C") };
        move_blocks(&mut tr, range, before.content().size(), None).unwrap();
        assert_eq!(titles(&before, &tr.doc), ["B", "C"]);
        let mut tr = Transform::new(before.clone());
        let heading = doc("# New\n").doc.content().nodes()[0].clone();
        tr.replace_with(place("Two."), place("Two."), heading.into()).unwrap();
        assert_eq!(titles(&before, &tr.doc), ["B", "New"]);

        // A blank line at the end is nobody's.
        let mut tr = Transform::new(before.clone());
        let end = before.content().size();
        let blank =
            Node::new("paragraph", None, doc_model::Fragment::from_nodes(Vec::new()), Vec::new())
                .unwrap();
        tr.replace_with(end, end, blank.into()).unwrap();
        assign_block_ids(&mut tr).unwrap();
        assert!(changed_passages(&before, &tr.doc).is_empty());
    }
}
