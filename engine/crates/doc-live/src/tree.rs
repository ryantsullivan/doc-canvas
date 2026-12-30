//! The document in the form that its writers share: a tree of Yjs types, in which each block is an
//! element and the text of a block is one Yjs text, with marks as its formatting. This is how
//! `y-tiptap` lays it out in the page (see `NOTICE.md`): both must read each other's. The marks of a
//! formula or another part of a text that is no text itself are attributes of its element, which that
//! package does not do by itself (`patches/`).

use crate::{Error, Result, any};
use doc_model::{Fragment, Mark, Node};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use yrs::types::text::YChange;
use yrs::types::{Attrs as Formats, Delta};
use yrs::{
    Any, OffsetKind, Out, ReadTxn, Text, TransactionMut, Xml, XmlElementPrelim, XmlElementRef,
    XmlFragment, XmlFragmentRef, XmlOut, XmlTextPrelim, XmlTextRef,
};

/// How deep the tree may be. A level of a list in Markdown takes two of these, and Markdown can have
/// a hundred levels.
const MAX_DEPTH: usize = 400;

/// What the name of an attribute that is a mark starts with. The key of the mark comes after it.
const MARK: &str = "mark:";

/// What a shared tree holds.
pub struct Tree {
    pub doc: Node,
    /// It has parts that the document leaves out: see [`Tree::repair`].
    pub is_broken: bool,
}

impl Tree {
    pub fn read(txn: &impl ReadTxn, root: &XmlFragmentRef) -> Result<Self> {
        let mut reader = Reader { txn, is_broken: false };
        let content = reader.children(root, 0)?;
        let doc = Node::new("doc", None, Fragment::from_nodes(content), Vec::new())?;
        Ok(Self { doc, is_broken: reader.is_broken })
    }

    /// Delete what the schema does not allow, as the page does too. Two texts next to each other, which
    /// two writers can leave, stay: moving the letters of one would give them back twice after an undo.
    pub fn repair(txn: &mut TransactionMut, root: &XmlFragmentRef) {
        repair(txn, root, 0);
    }

    /// Change the shared tree into `doc`, and leave alone what is the same in both, so that what
    /// others write there meanwhile is kept.
    pub fn write(txn: &mut TransactionMut, root: &XmlFragmentRef, doc: &Node) {
        write_children(txn, root, doc);
    }
}

fn repair(txn: &mut TransactionMut, parent: &XmlFragmentRef, depth: usize) {
    if depth > MAX_DEPTH {
        return;
    }
    let children: Vec<_> = parent.children(txn).collect();
    let mut index = 0;
    for child in children {
        let is_kept = match &child {
            XmlOut::Element(element) => {
                repair(txn, element.as_ref(), depth + 1);
                let mut reader = Reader { txn: &*txn, is_broken: false };
                !matches!(reader.block(element, depth), Ok(None))
            }
            XmlOut::Text(text) => pieces(txn, text).is_some(),
            XmlOut::Fragment(_) => true,
        };
        if is_kept {
            index += 1;
        } else {
            parent.remove_range(txn, index, 1);
        }
    }
}

struct Reader<'a, T> {
    txn: &'a T,
    is_broken: bool,
}

impl<T: ReadTxn> Reader<'_, T> {
    fn children(&mut self, parent: &XmlFragmentRef, depth: usize) -> Result<Vec<Node>> {
        if depth > MAX_DEPTH {
            return Err(Error::TooDeep);
        }
        let mut nodes = Vec::new();
        for child in parent.children(self.txn) {
            match child {
                XmlOut::Element(element) => nodes.extend(self.block(&element, depth)?),
                // The root holds no text, but another program can put it there.
                XmlOut::Text(text) if depth > 0 => match texts(self.txn, &text) {
                    Some(texts) => nodes.extend(texts),
                    None => self.is_broken = true,
                },
                _ => {}
            }
        }
        Ok(nodes)
    }

    fn block(&mut self, element: &XmlElementRef, depth: usize) -> Result<Option<Node>> {
        let children = self.children(element.as_ref(), depth + 1)?;
        let (attrs, marks) = attrs_and_marks(&stored_attrs(self.txn, element));
        let node = Node::new(element.tag(), Some(&attrs), Fragment::from_nodes(children), marks);
        let node = node.ok().filter(Node::can_hold_content);
        self.is_broken |= node.is_none();
        Ok(node)
    }
}

fn stored_attrs(txn: &impl ReadTxn, element: &XmlElementRef) -> Map<String, Value> {
    let attrs = element.attributes(txn).filter_map(|(name, value)| match value {
        Out::Any(value) => Some((name.to_owned(), any::to_json(&value)?)),
        _ => None,
    });
    attrs.collect()
}

/// The attributes of an element apart from its marks. One that the schema does not have is left out.
fn attrs_and_marks(stored: &Map<String, Value>) -> (Map<String, Value>, Vec<Mark>) {
    let (mut attrs, mut marks) = (Map::new(), Vec::new());
    for (name, value) in stored {
        match name.strip_prefix(MARK) {
            Some(key) => marks.extend(Mark::new(mark_name(key), value.as_object())),
            None => {
                attrs.insert(name.clone(), value.clone());
            }
        }
    }
    (attrs, marks)
}

/// All that an element has as attributes: those of the node, and its marks.
fn all_attrs(node: &Node) -> Map<String, Value> {
    let marks = node.marks().iter().map(|mark| {
        let attrs = mark.attrs().map().clone();
        (format!("{MARK}{}", mark_key(mark)), Value::Object(attrs))
    });
    let attrs = node.attrs().map().iter().map(|(name, value)| (name.clone(), value.clone()));
    attrs.chain(marks).collect()
}

/// A text in parts with the same formatting, or `None` when it holds more than text.
fn pieces(txn: &impl ReadTxn, text: &XmlTextRef) -> Option<Vec<(Arc<str>, Formats)>> {
    let pieces = text.diff(txn, YChange::identity).into_iter();
    let pieces = pieces.map(|piece| match piece.insert {
        Out::Any(Any::String(text)) => Some((text, *piece.attributes.unwrap_or_default())),
        _ => None,
    });
    pieces.collect::<Option<Vec<_>>>().filter(|pieces| {
        let mut names = pieces.iter().flat_map(|(_, formats)| formats.keys());
        names.all(|name| doc_model::schema().mark(mark_name(name)).is_some())
    })
}

fn texts(txn: &impl ReadTxn, text: &XmlTextRef) -> Option<Vec<Node>> {
    let pieces = pieces(txn, text)?.into_iter().map(|(text, formats)| {
        // They have no order here: give them one, so that the same text always reads the same.
        let mut formats: Vec<_> = formats.into_iter().collect();
        formats.sort_by(|(a, _), (b, _)| a.cmp(b));
        let marks = formats.iter().map(|(name, attrs)| {
            let attrs = any::to_json(attrs);
            Mark::new(mark_name(name), attrs.as_ref().and_then(Value::as_object)).ok()
        });
        Some(Node::from_text(&text, marks.collect::<Option<_>>()?))
    });
    pieces.collect()
}

/// The words of a text, without its formatting.
pub fn words(txn: &impl ReadTxn, text: &XmlTextRef) -> String {
    pieces(txn, text).into_iter().flatten().map(|(text, _)| text).collect::<Vec<_>>().concat()
}

/// A mark that a text can have more than once has a hash of its attributes in its key.
fn mark_name(key: &str) -> &str {
    const HASH: usize = 8;
    let split = key.len().checked_sub(HASH + 2).and_then(|at| key.split_at_checked(at));
    match split.and_then(|(name, end)| Some((name, end.strip_prefix("--")?))) {
        Some((name, hash))
            if hash.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)) =>
        {
            name
        }
        _ => key,
    }
}

fn mark_key(mark: &Mark) -> Arc<str> {
    if !mark.kind().can_repeat() {
        return mark.name().into();
    }
    let attrs = mark.attrs().map();
    let value = if attrs.is_empty() {
        json!({ "type": mark.name() })
    } else {
        json!({ "type": mark.name(), "attrs": attrs })
    };
    let mut bytes = Vec::new();
    any::encode(&value, &mut bytes);
    let mut hash = [0; 6];
    for (index, byte) in Sha256::digest(&bytes).into_iter().enumerate() {
        hash[index % 6] ^= byte;
    }
    format!("{}--{}", mark.name(), base64(&hash)).into()
}

/// The length is a multiple of three.
fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let digits = bytes.as_chunks().0.iter().flat_map(|[a, b, c]| {
        let bits = u32::from_be_bytes([0, *a, *b, *c]);
        [18, 12, 6, 0].map(|shift| char::from(DIGITS[(bits >> shift) as usize & 63]))
    });
    digits.collect()
}

fn formats(marks: &[Mark]) -> Formats {
    marks.iter().map(|mark| (mark_key(mark), any::from_map(mark.attrs().map()))).collect()
}

/// A child in the shared tree: the texts next to each other in the document are one there.
#[derive(Clone, Copy)]
enum Child<'a> {
    Texts(&'a [Node]),
    Block(&'a Node),
}

fn children_of(node: &Node) -> Vec<Child<'_>> {
    let groups = node.children().chunk_by(|a, b| a.is_text() && b.is_text());
    let children = groups.map(|group| match group {
        [block] if !block.is_text() => Child::Block(block),
        texts => Child::Texts(texts),
    });
    children.collect()
}

fn write_children(txn: &mut TransactionMut, parent: &XmlFragmentRef, node: &Node) {
    let new = children_of(node);
    let old: Vec<_> = parent.children(txn).collect();
    let shortest = new.len().min(old.len());
    let mut left = 0;
    while left < shortest && is_same(txn, &old[left], new[left]) {
        left += 1;
    }
    let mut right = 0;
    while right + left + 1 < shortest
        && is_same(txn, &old[old.len() - right - 1], new[new.len() - right - 1])
    {
        right += 1;
    }

    while old.len() > left + right && new.len() > left + right {
        let (first, last) = (&old[left], &old[old.len() - right - 1]);
        let (new_first, new_last) = (new[left], new[new.len() - right - 1]);
        if let (XmlOut::Text(text), Child::Texts(texts)) = (first, new_first) {
            if !is_same_text(txn, text, texts) {
                write_text(txn, text, texts);
            }
            left += 1;
            continue;
        }
        let first = same_kind(first, new_first);
        let last = same_kind(last, new_last);
        // When both ends can be changed into the new ones, start with the one that is more alike.
        let is_first = match (first, last) {
            (Some(first), Some(last)) => alike(txn, first) >= alike(txn, last),
            (first, _) => first.is_some(),
        };
        if let Some((element, block)) = first.filter(|_| is_first) {
            write_block(txn, element, block);
            left += 1;
        } else if let Some((element, block)) = last {
            write_block(txn, element, block);
            right += 1;
        } else {
            parent.remove_range(txn, left as u32, 1);
            insert(txn, parent, left, new_first);
            left += 1;
        }
    }

    let added = new.get(left..new.len().saturating_sub(right)).unwrap_or_default();
    for (index, child) in added.iter().enumerate() {
        insert(txn, parent, left + index, *child);
    }
    match &old[..] {
        // Keep the text of a block that is now empty, so that the cursors in it keep their place.
        [XmlOut::Text(text)] if new.is_empty() => remove_text(txn, text, 0, text.len(txn)),
        _ if old.len() > left + right => {
            let gone = old.len() - left - right;
            parent.remove_range(txn, (left + added.len()) as u32, gone as u32);
        }
        _ => {}
    }
}

fn same_kind<'a>(old: &'a XmlOut, new: Child<'a>) -> Option<(&'a XmlElementRef, &'a Node)> {
    match (old, new) {
        (XmlOut::Element(element), Child::Block(block)) if **element.tag() == *block.name() => {
            Some((element, block))
        }
        _ => None,
    }
}

/// How many children at both ends are the same.
fn alike(txn: &TransactionMut, (element, block): (&XmlElementRef, &Node)) -> usize {
    let old: Vec<_> = element.children(txn).collect();
    let new = children_of(block);
    let shortest = old.len().min(new.len());
    let is_same = |(old, new): &(&XmlOut, &Child)| is_same(txn, old, **new);
    let left = old.iter().zip(&new).take_while(is_same).count();
    let ends = old.iter().rev().zip(new.iter().rev()).take(shortest - left);
    left + ends.take_while(is_same).count()
}

fn write_block(txn: &mut TransactionMut, element: &XmlElementRef, block: &Node) {
    let stored = stored_attrs(txn, element);
    let attrs = all_attrs(block);
    for (name, value) in &attrs {
        if value.is_null() {
            element.remove_attribute(txn, name);
        } else if stored.get(name) != Some(value) {
            element.insert_attribute(txn, name.as_str(), any::from_json(value));
        }
    }
    for name in stored.keys().filter(|name| !attrs.contains_key(*name)) {
        element.remove_attribute(txn, name);
    }
    write_children(txn, element.as_ref(), block);
}

fn insert(txn: &mut TransactionMut, parent: &XmlFragmentRef, index: usize, child: Child) {
    match child {
        Child::Texts(texts) => {
            let text = parent.insert(txn, index as u32, XmlTextPrelim::new(""));
            text.apply_delta(
                txn,
                texts.iter().map(|text| {
                    Delta::Inserted(text.text(), Some(Box::new(formats(text.marks()))))
                }),
            );
        }
        Child::Block(block) => {
            let element = parent.insert(txn, index as u32, XmlElementPrelim::empty(block.name()));
            for (name, value) in all_attrs(block).iter().filter(|(_, value)| !value.is_null()) {
                element.insert_attribute(txn, name.as_str(), any::from_json(value));
            }
            for (index, child) in children_of(block).into_iter().enumerate() {
                insert(txn, element.as_ref(), index, child);
            }
        }
    }
}

fn write_text(txn: &mut TransactionMut, text: &XmlTextRef, texts: &[Node]) {
    let units = |text: &str, kind| match kind {
        OffsetKind::Bytes => text.len() as u32,
        OffsetKind::Utf16 => text.encode_utf16().count() as u32,
    };
    let kind = txn.doc().offset_kind();
    let mut old = String::new();
    // Taking a format away is setting it to null.
    let mut cleared = Formats::new();
    // The formats before each piece of the old text.
    let mut before = vec![(0, Formats::new())];
    for piece in text.diff(txn, YChange::identity) {
        if let Out::Any(Any::String(text)) = &piece.insert {
            old.push_str(text);
        }
        let formats = *piece.attributes.unwrap_or_default();
        cleared.extend(formats.keys().map(|name| (name.clone(), Any::Null)));
        before.push((old.len(), formats));
    }
    // All of them, since the end of a format can be there without the text that had it.
    let marks = doc_model::schema().marks().iter().filter(|kind| !kind.can_repeat());
    let others: Vec<Arc<str>> = marks.map(|kind| kind.name.as_str().into()).collect();
    // The formats of the old text come first, as in `y-tiptap`: undoing a change takes away the outer
    // one of two that say the same, and the order says which that is.
    let all_of = |formats: Formats| {
        let mut all = cleared.clone();
        all.extend(formats);
        for name in &others {
            all.entry(name.clone()).or_insert(Any::Null);
        }
        all
    };
    let new: String = texts.iter().map(Node::text).collect();
    let start = same_start(old.chars(), new.chars());
    let end = same_start(old[start..].chars().rev(), new[start..].chars().rev());
    let at = units(&old[..start], kind);
    let gone = units(&old[start..old.len() - end], kind);
    if gone > 0 {
        remove_text(txn, text, at, gone);
    }
    // What is new is first formatted as what is before it.
    let current = before.into_iter().find(|(end, _)| *end >= start);
    let same = all_of(current.map(|(_, formats)| formats).unwrap_or_default());
    text.insert_with_attributes(txn, at, &new[start..new.len() - end], same);
    text.apply_delta(
        txn,
        texts.iter().map(|text| {
            let all = all_of(formats(text.marks()));
            Delta::<Any>::Retain(units(text.text(), kind), Some(Box::new(all)))
        }),
    );
}

/// As a delta, which also takes away the formats that then hold nothing.
fn remove_text(txn: &mut TransactionMut, text: &XmlTextRef, at: u32, len: u32) {
    text.apply_delta(txn, [Delta::<Any>::Retain(at, None), Delta::Deleted(len)]);
}

/// How many bytes two texts have in common before the first letter that differs.
fn same_start(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> usize {
    a.zip(b).take_while(|(a, b)| a == b).map(|(a, _)| a.len_utf8()).sum()
}

fn is_same(txn: &impl ReadTxn, old: &XmlOut, new: Child) -> bool {
    match (old, new) {
        (XmlOut::Text(text), Child::Texts(texts)) => is_same_text(txn, text, texts),
        (XmlOut::Element(element), Child::Block(block)) => {
            let children = children_of(block);
            **element.tag() == *block.name()
                && element.len(txn) as usize == children.len()
                && has_same_attrs(&stored_attrs(txn, element), &all_attrs(block))
                && element.children(txn).zip(children).all(|(old, new)| is_same(txn, &old, new))
        }
        _ => false,
    }
}

/// A null is the same as nothing.
fn has_same_attrs(stored: &Map<String, Value>, attrs: &Map<String, Value>) -> bool {
    let set = |map: &Map<String, Value>| map.values().filter(|value| !value.is_null()).count();
    set(stored) == set(attrs)
        && stored.iter().all(|(name, value)| value.is_null() || attrs.get(name) == Some(value))
}

fn is_same_text(txn: &impl ReadTxn, text: &XmlTextRef, texts: &[Node]) -> bool {
    let Some(pieces) = pieces(txn, text) else { return false };
    let has_same_formats = |formats: &Formats, marks: &[Mark]| {
        formats.len() == marks.len()
            && marks.iter().all(|mark| {
                formats.get(&mark_key(mark)).and_then(any::to_json).is_some_and(|stored| {
                    has_same_attrs(stored.as_object().unwrap_or(&Map::new()), mark.attrs().map())
                })
            })
    };
    pieces.len() == texts.len()
        && pieces.iter().zip(texts).all(|((text, formats), node)| {
            **text == *node.text() && has_same_formats(formats, node.marks())
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use yrs::updates::decoder::Decode;
    use yrs::{Doc, Transact, Update};

    fn shared(client: u64) -> (Doc, XmlFragmentRef) {
        let doc = Doc::with_client_id(client);
        let root = doc.get_or_insert_xml_fragment("content");
        (doc, root)
    }

    fn read_markdown(markdown: &str) -> Node {
        let doc = doc_markdown::parse(markdown).expect("a file that can be read").doc;
        Node::from_json(&doc).expect("a document")
    }

    fn write(doc: &Doc, root: &XmlFragmentRef, node: &Node) {
        Tree::write(&mut doc.transact_mut(), root, node);
    }

    fn read(doc: &Doc, root: &XmlFragmentRef) -> Tree {
        Tree::read(&doc.transact(), root).expect("a tree that can be read")
    }

    fn sync(from: &Doc, to: &Doc) {
        let known = to.transact().state_vector();
        let update = from.transact().encode_state_as_update_v1(&known);
        let update = Update::decode_v1(&update).expect("an update");
        to.transact_mut().apply_update(update).expect("an update that applies");
    }

    #[test]
    fn a_document_reads_as_it_was_written() {
        let (doc, root) = shared(1);
        for markdown in [
            "# One\n\nTwo **three** 😀 `four`\n",
            "- a\n  - b\n\n---\n",
            "Ⅳ 😀 é\n",
            "**One $x$** [two ![a](b.png)](https://site.example)\n",
            "",
        ] {
            let node = read_markdown(markdown);
            write(&doc, &root, &node);
            let tree = read(&doc, &root);
            assert_eq!(tree.doc, node);
            assert!(!tree.is_broken);
        }
    }

    #[test]
    fn what_others_write_meanwhile_is_kept() {
        let ((one, root), (two, other)) = (shared(1), shared(2));
        write(&one, &root, &read_markdown("One two three\n\nFour\n"));
        sync(&one, &two);
        write(&one, &root, &read_markdown("One 2 three\n\nFour\n"));
        write(&two, &other, &read_markdown("One two three!\n\nFour five\n\nSix\n"));
        sync(&two, &one);
        sync(&one, &two);
        let expected = read_markdown("One 2 three!\n\nFour five\n\nSix\n");
        assert_eq!(read(&one, &root).doc, expected);
        assert_eq!(read(&two, &other).doc, expected);
    }

    #[test]
    fn what_two_start_in_an_empty_block_reads_as_one_text() {
        let ((one, root), (two, other)) = (shared(1), shared(2));
        let empty = Node::new("doc", None, Node::empty_paragraph().into(), vec![]);
        write(&one, &root, &empty.expect("a document"));
        sync(&one, &two);
        write(&one, &root, &read_markdown("One\n"));
        write(&two, &other, &read_markdown("Two\n"));
        sync(&two, &one);
        assert_eq!(read(&one, &root).doc.all_text(), "OneTwo");
        write(&one, &root, &read_markdown("OneTwo three\n"));
        sync(&one, &two);
        assert_eq!(read(&two, &other).doc, read_markdown("OneTwo three\n"));
    }

    #[test]
    fn a_block_that_the_schema_does_not_have_goes() {
        let (doc, root) = shared(1);
        write(&doc, &root, &read_markdown("One\n\nTwo\n"));
        root.insert(&mut doc.transact_mut(), 1, XmlElementPrelim::empty("unknown"));
        let tree = read(&doc, &root);
        assert!(tree.is_broken);
        assert_eq!(tree.doc, read_markdown("One\n\nTwo\n"));
        Tree::repair(&mut doc.transact_mut(), &root);
        assert_eq!(root.len(&doc.transact()), 2);
        assert!(!read(&doc, &root).is_broken);
    }

    #[test]
    fn a_tree_that_is_too_deep_is_refused() {
        let deep = |levels| {
            let (doc, root) = shared(1);
            let mut txn = doc.transact_mut();
            let mut parent = root.clone();
            for _ in 0..levels {
                let quote = parent.insert(&mut txn, 0, XmlElementPrelim::empty("blockquote"));
                let inside: &XmlFragmentRef = quote.as_ref();
                parent = inside.clone();
            }
            parent.insert(&mut txn, 0, XmlElementPrelim::empty("paragraph"));
            drop(txn);
            let result = Tree::read(&doc.transact(), &root);
            Tree::repair(&mut doc.transact_mut(), &root);
            result.map(|tree| write(&doc, &root, &tree.doc))
        };
        // The threads that read it have no more stack than this.
        let thread = std::thread::Builder::new().stack_size(2 << 20);
        let results = thread.spawn(move || (deep(MAX_DEPTH - 1).is_ok(), deep(2000).is_err()));
        assert_eq!(results.expect("a thread").join().expect("no overflow"), (true, true));
    }

    #[test]
    fn a_mark_that_can_repeat_has_the_key_that_the_page_gives_it() {
        let attrs = json!({ "id": "c1" });
        let mark = Mark::new("comment", attrs.as_object()).expect("a mark");
        assert_eq!(&*mark_key(&mark), "comment--1tiVU/zO");
        assert_eq!(mark_name("comment--MK5AZUNu"), "comment");
        assert_eq!(mark_name("comment--short"), "comment--short");
    }
}
