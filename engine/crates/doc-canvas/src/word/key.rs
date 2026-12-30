//! What an export writes into a Word document to know its paragraphs again when it comes back: hidden
//! bookmarks, which Word keeps with the text. Their names can have 40 characters.

use super::plan::words_of;
use super::read::{By, read_body};
use super::text::{original, textblocks};
use doc_model::Node;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fmt::Write;

/// The start of the name for a block. The scripts of the export write it with only the block's id.
const BLOCK: &str = "_dc_";
/// For a paragraph that is only a part of a block, such as the title of a callout.
const PART: &str = "_dcp_";
/// For the blocks that were exported, three in each name: their ids without the `b`, and a hash of their text.
const LIST: &str = "_dcl_";
/// For a change that was open when the document was exported.
const CHANGE: &str = "_dcr_";

/// What the bookmark of a paragraph says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Key {
    pub bid: String,
    /// The text of the paragraph in the file, and that of the block, as they were.
    pub in_file: String,
    pub in_doc: String,
}

fn is_id(id: &str) -> bool {
    id.len() == 9 && id.starts_with('b') && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

impl Key {
    pub fn read(name: &str) -> Option<Self> {
        let mut parts = name.strip_prefix(BLOCK)?.split('_');
        let bid = parts.next().filter(|id| is_id(id))?;
        let (in_file, in_doc) =
            parts.next().and_then(|both| both.split_at_checked(5)).unwrap_or_default();
        Some(Self { bid: bid.into(), in_file: in_file.into(), in_doc: in_doc.into() })
    }

    /// The hash of the text of a paragraph that is only a part of a block.
    pub fn part(name: &str) -> Option<&str> {
        name.strip_prefix(PART)?.split('_').nth(1)
    }
}

/// What the export says of the whole document.
#[derive(Debug, Default)]
pub struct Stamp {
    /// The changes that were open.
    open: HashSet<String>,
    /// The blocks that it had, in order, and the hashes of their text.
    pub blocks: Vec<(String, String)>,
}

impl Stamp {
    pub fn read(&mut self, name: &str) {
        let hash = name.strip_prefix(CHANGE).and_then(|rest| rest.split('_').next());
        self.open.extend(hash.map(Into::into));
        for block in name.strip_prefix(LIST).unwrap_or_default().split('_') {
            if let Some((id, hash)) = block.split_at_checked(8).filter(|(_, hash)| hash.len() == 3)
            {
                self.blocks.push((format!("b{id}"), hash.into()));
            }
        }
    }

    pub fn is_ours(&self, by: &By) -> bool {
        !self.open.is_empty() && self.open.contains(&hash_of(by))
    }
}

fn hash_of(by: &By) -> String {
    // Word can leave out what is less than a second.
    let date = by.date.get(..19).unwrap_or(&by.date);
    hash(&format!("{}\n{date}", by.name), 8)
}

/// The first digits of a hash.
pub fn hash(text: &str, digits: usize) -> String {
    let mut hash = String::new();
    for byte in Sha256::digest(text).iter().take(digits.div_ceil(2)) {
        let _ = write!(hash, "{byte:02x}");
    }
    hash.truncate(digits);
    hash
}

/// Put into the text of an exported document what the bookmarks have to say. It stays as it is when it cannot
/// be read.
pub fn stamp(xml: &str, doc: &Node) -> String {
    let Some((file, spots)) = read_body(xml) else { return xml.into() };
    let blocks = textblocks(doc);
    // Bookmarks have numbers of their own; the export has none this high.
    let mut number = 1_000_000;
    let mut mark = |name: &str| {
        number += 1;
        format!(
            "<w:bookmarkStart w:id=\"{number}\" w:name=\"{name}\"/><w:bookmarkEnd w:id=\"{number}\"/>"
        )
    };
    let mut open: Vec<String> = Vec::new();
    for by in file
        .paras
        .iter()
        .flat_map(|para| para.chars.iter().map(|char| &char.state).chain([&para.end]))
    {
        if let Some(by) = by.by() {
            let hash = hash_of(by);
            if !open.contains(&hash) {
                open.push(hash);
            }
        }
    }
    let text_of =
        |bid: &str| blocks.iter().find(|block| block.bid == bid).map(|block| original(block.node));
    let sent = file.paras.iter().filter_map(|para| para.key.as_ref());
    let sent: Vec<String> = sent
        .filter_map(|key| Some(format!("{}{}", &key.bid[1..], hash(&text_of(&key.bid)?, 3))))
        .collect();
    let mut out = String::with_capacity(xml.len() + xml.len() / 8);
    let mut done = 0;
    for (at, (para, spot)) in file.paras.iter().zip(&spots).enumerate() {
        let Some(inside) = spot.inside else { continue };
        let mut marks = String::new();
        if done == 0 {
            open.iter().for_each(|hash| marks += &mark(&format!("{CHANGE}{hash}")));
            sent.chunks(3).for_each(|ids| marks += &mark(&format!("{LIST}{}", ids.join("_"))));
        }
        if spot.key.is_none() {
            marks += &mark(&format!("{PART}{at}_{}", hash(&words_of(&para.text()), 5)));
        }
        out += &xml[done..inside];
        out += &marks;
        done = inside;
        let (Some(key), Some(place)) = (&para.key, &spot.key) else { continue };
        let in_doc = text_of(&key.bid).map_or_else(|| "0".repeat(5), |text| hash(&text, 5));
        out += &xml[done..place.start];
        let _ = write!(out, "{BLOCK}{}_{}{in_doc}", key.bid, hash(&para.text(), 5));
        done = place.end;
    }
    out += &xml[done..];
    out
}
