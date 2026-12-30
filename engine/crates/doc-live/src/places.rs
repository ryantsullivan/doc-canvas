//! Places in a document that stay where they are when others change the text around them, as presence
//! shows them. The page reads and writes the same ones. `kind` is how the document counts text.

use crate::tree::words;
use yrs::branch::Branch;
use yrs::{
    Assoc, BranchID, IndexedSequence, OffsetKind, ReadTxn, StickyIndex, XmlFragment,
    XmlFragmentRef, XmlOut,
};

/// How many positions a child takes up.
fn size(txn: &impl ReadTxn, child: &XmlOut) -> usize {
    match child {
        XmlOut::Element(element) => match doc_model::schema().node(element.tag()) {
            None => 0,
            Some(kind) if kind.is_leaf => 1,
            Some(_) => 2 + content_size(txn, element.as_ref()),
        },
        XmlOut::Text(text) => doc_model::text::units(&words(txn, text)),
        XmlOut::Fragment(_) => 0,
    }
}

fn content_size(txn: &impl ReadTxn, parent: &XmlFragmentRef) -> usize {
    parent.children(txn).map(|child| size(txn, &child)).sum()
}

/// The place that is now at a position in the content of `parent`.
pub fn place(
    txn: &impl ReadTxn,
    kind: OffsetKind,
    parent: &XmlFragmentRef,
    at: usize,
) -> Option<StickyIndex> {
    let mut rest = at;
    for (index, child) in parent.children(txn).enumerate() {
        let size = size(txn, &child);
        match &child {
            XmlOut::Text(text) if rest <= size => {
                let words = words(txn, text);
                let offset = match kind {
                    OffsetKind::Bytes => doc_model::text::byte(&words, rest),
                    OffsetKind::Utf16 => rest,
                };
                return text.sticky_index(txn, offset as u32, Assoc::Before);
            }
            XmlOut::Element(_) if rest == 0 => {
                return parent.sticky_index(txn, index as u32, Assoc::After);
            }
            XmlOut::Element(element) if rest < size => {
                return place(txn, kind, element.as_ref(), rest - 1);
            }
            _ => rest -= size,
        }
    }
    (rest == 0).then(|| StickyIndex::from_type(txn, parent, Assoc::After))
}

/// Where a place is now, or `None` when what it was in is gone.
pub fn position(
    txn: &impl ReadTxn,
    kind: OffsetKind,
    root: &XmlFragmentRef,
    place: &StickyIndex,
) -> Option<usize> {
    let place = place.get_offset(txn)?;
    find(txn, kind, root, &place.branch.id(), place.index as usize)
}

fn id(shared: &impl AsRef<Branch>) -> BranchID {
    shared.as_ref().id()
}

fn find(
    txn: &impl ReadTxn,
    kind: OffsetKind,
    parent: &XmlFragmentRef,
    branch: &BranchID,
    index: usize,
) -> Option<usize> {
    if id(parent) == *branch {
        return Some(parent.children(txn).take(index).map(|child| size(txn, &child)).sum());
    }
    let mut start = 0;
    for child in parent.children(txn) {
        match &child {
            XmlOut::Text(text) if id(text) == *branch => {
                let words = words(txn, text);
                let offset = match kind {
                    OffsetKind::Bytes => doc_model::text::units(words.get(..index)?),
                    OffsetKind::Utf16 => index,
                };
                return Some(start + offset);
            }
            XmlOut::Element(element) => {
                if let Some(at) = find(txn, kind, element.as_ref(), branch, index) {
                    return Some(start + 1 + at);
                }
            }
            _ => {}
        }
        start += size(txn, &child);
    }
    None
}
