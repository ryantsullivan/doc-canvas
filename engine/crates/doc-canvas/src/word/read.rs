//! What is in a Word document that comes back: its paragraphs with the changes that Word tracked in them,
//! and its comments.

use super::charts::{self, Changed};
use super::key::{Key, Stamp};
use crate::zip::unzip;
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::Arc;

/// For everything that is no text: pictures, formulas, notes.
pub const OBJECT: char = '\u{fffc}';
/// Of all the parts that are read, unpacked.
const MOST: usize = 120_000_000;
/// Deeper than any real document.
const DEEPEST: usize = 100;

/// Who made a change or a comment, and when, as Word writes it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct By {
    pub name: String,
    /// Empty when the file does not say.
    pub date: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum State {
    #[default]
    Kept,
    New(Arc<By>),
    Gone(Arc<By>),
    /// What one person added and another one took out again.
    Never,
}

impl State {
    pub fn by(&self) -> Option<&Arc<By>> {
        match self {
            Self::Kept | Self::Never => None,
            Self::New(by) | Self::Gone(by) => Some(by),
        }
    }

    pub fn is_new(&self) -> bool {
        matches!(self, Self::New(_))
    }

    pub fn is_gone(&self) -> bool {
        matches!(self, Self::Gone(_))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Look {
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub code: bool,
    /// Where a link to the web goes.
    pub link: Option<Arc<str>>,
}

#[derive(Clone, Debug)]
pub struct Char {
    pub char: char,
    pub state: State,
    pub look: Arc<Look>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct List {
    pub level: usize,
    pub is_ordered: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Para {
    pub key: Option<Key>,
    /// Whether the export wrote it. It has no key when it is only a part of a block.
    pub is_ours: bool,
    /// The hash of its text when it was exported, for one without a key.
    pub part: Option<String>,
    pub chars: Vec<Char>,
    /// What happens to its end: a new one splits a paragraph, and one that goes joins two.
    pub end: State,
    /// The level of a heading, or 0.
    pub heading: usize,
    pub list: Option<List>,
    /// The table cell that it is in.
    pub cell: Option<usize>,
    /// How far it is from the side, as Word writes it.
    pub indent: String,
    pub is_code: bool,
    /// It has a line at its side, as a quote does.
    pub is_framed: bool,
}

impl Para {
    pub fn text(&self) -> String {
        self.chars.iter().map(|char| char.char).collect()
    }
}

#[derive(Clone, Debug, Default)]
pub struct Note {
    pub by: By,
    pub text: String,
    /// The one that it answers, by its place in the list.
    pub parent: Option<usize>,
    pub is_done: bool,
    /// Where it starts and ends: a paragraph, and a place in its text.
    pub place: Option<(Place, Place)>,
}

#[derive(Debug, Default)]
pub struct Returned {
    pub paras: Vec<Para>,
    pub notes: Vec<Note>,
    /// Who saved it last, and when.
    pub saved: By,
    pub is_tracking: bool,
    /// Changes of only the looks, and rows and cells that come or go.
    pub looks: usize,
    pub rows: usize,
    /// Changes in footnotes.
    pub footnotes: usize,
    /// The charts whose rows were changed.
    pub charts: Vec<Changed>,
    /// The blocks that were exported, and the hashes of their text.
    pub sent: Vec<(String, String)>,
}

pub type Xml<'a, 'b> = Node<'a, 'b>;

pub fn attr<'a>(node: Xml<'a, '_>, name: &str) -> Option<&'a str> {
    node.attributes().find(|attr| attr.name() == name).map(|attr| attr.value())
}

pub fn child<'a, 'b>(node: Xml<'a, 'b>, name: &str) -> Option<Xml<'a, 'b>> {
    node.children().find(|child| child.has_tag_name_of(name))
}

fn value<'a>(node: Xml<'a, '_>, name: &str) -> Option<&'a str> {
    attr(child(node, name)?, "val")
}

/// A property that is on unless it says otherwise.
fn is_on(node: Xml, name: &str) -> bool {
    child(node, name)
        .is_some_and(|it| !matches!(attr(it, "val"), Some("0" | "false" | "none" | "off")))
}

pub trait Named {
    fn has_tag_name_of(&self, name: &str) -> bool;
}

impl Named for Xml<'_, '_> {
    /// Word has two namespaces for the same names, so only the name counts.
    fn has_tag_name_of(&self, name: &str) -> bool {
        self.is_element() && self.tag_name().name() == name
    }
}

pub fn parse(text: &str) -> Option<Document<'_>> {
    let options = ParsingOptions { allow_dtd: false, nodes_limit: 20_000_000 };
    // It calls itself for each element inside another one.
    if depth(text)? > 400 {
        return None;
    }
    Document::parse_with_options(text, options).ok()
}

/// A paragraph, and a place in its text.
type Place = (usize, usize);

/// How many elements are inside each other at most.
fn depth(text: &str) -> Option<usize> {
    let (mut depth, mut deepest) = (0_usize, 0);
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        rest = &rest[at..];
        let after = |end: &str| rest.find(end).map(|at| &rest[at + end.len()..]);
        if rest.starts_with("<!--") {
            rest = after("-->")?;
        } else if rest.starts_with("<![CDATA[") {
            rest = after("]]>")?;
        } else if rest.starts_with("<?") {
            rest = after("?>")?;
        } else if rest.starts_with("</") {
            depth = depth.saturating_sub(1);
            rest = after(">")?;
        } else {
            // A value can have the sign that ends a tag.
            let mut quote = None;
            let end = rest.bytes().position(|byte| match (quote, byte) {
                (Some(open), _) => {
                    if open == byte {
                        quote = None;
                    }
                    false
                }
                (None, b'"' | b'\'') => {
                    quote = Some(byte);
                    false
                }
                _ => byte == b'>',
            })?;
            if !rest[..end].ends_with('/') {
                depth += 1;
                deepest = deepest.max(depth);
            }
            rest = &rest[end + 1..];
        }
    }
    Some(deepest)
}

/// What the other parts of the file say of a paragraph.
#[derive(Default)]
struct About {
    headings: HashMap<String, usize>,
    /// The numberings that count, by id and level.
    ordered: HashSet<(String, usize)>,
    links: HashMap<String, Arc<str>>,
}

impl About {
    fn styles(&mut self, xml: &Document) {
        for style in xml.descendants().filter(|node| node.has_tag_name_of("style")) {
            let name = value(style, "name").unwrap_or_default().to_ascii_lowercase();
            let level = name.strip_prefix("heading ").and_then(|level| level.parse().ok());
            if let (Some(id), Some(level @ 1..=6)) = (attr(style, "styleId"), level) {
                self.headings.insert(id.into(), level);
            }
        }
    }

    fn numbering(&mut self, xml: &Document) {
        let mut kinds: HashMap<&str, Vec<usize>> = HashMap::new();
        for kind in xml.descendants().filter(|node| node.has_tag_name_of("abstractNum")) {
            let levels = kind.children().filter(|node| node.has_tag_name_of("lvl"));
            let levels = levels
                .filter(|level| !matches!(value(*level, "numFmt"), None | Some("bullet" | "none")));
            let levels = levels.filter_map(|level| attr(level, "ilvl")?.parse().ok());
            kinds.insert(attr(kind, "abstractNumId").unwrap_or_default(), levels.collect());
        }
        for num in xml.descendants().filter(|node| node.has_tag_name_of("num")) {
            let levels = value(num, "abstractNumId").and_then(|kind| kinds.get(kind));
            let id = attr(num, "numId").unwrap_or_default();
            self.ordered.extend(levels.into_iter().flatten().map(|level| (id.to_owned(), *level)));
        }
    }

    fn relations(&mut self, xml: &Document) {
        for link in xml.descendants().filter(|node| attr(*node, "TargetMode") == Some("External")) {
            let (Some(id), Some(target)) = (attr(link, "Id"), attr(link, "Target")) else {
                continue;
            };
            let start = target.to_ascii_lowercase();
            if ["https://", "http://", "mailto:"].iter().any(|scheme| start.starts_with(scheme)) {
                self.links.insert(id.into(), target.into());
            }
        }
    }
}

/// Reads the text of a document, from its first paragraph to its last.
#[derive(Default)]
struct Reader {
    about: About,
    out: Returned,
    /// The first element of each paragraph and where things can be put in it, for the export.
    spots: Vec<Spot>,
    starts: HashMap<String, Place>,
    places: HashMap<String, (Place, Place)>,
    stamp: Stamp,
    bys: HashSet<Arc<By>>,
    cells: usize,
    cell: Option<usize>,
    /// The start of the next paragraph, when the end between them was never there.
    start: Option<Para>,
}

#[derive(Debug)]
pub struct Spot {
    /// The name of the bookmark with its key, in the text of the file.
    pub key: Option<Range<usize>>,
    /// Right after its properties, or `None` for one that has nothing in it.
    pub inside: Option<usize>,
}

#[derive(Clone)]
struct Around {
    state: State,
    link: Option<Arc<str>>,
    depth: usize,
}

impl Reader {
    fn by(&mut self, node: Xml) -> Arc<By> {
        let name: String =
            attr(node, "author").unwrap_or_default().trim().chars().take(100).collect();
        let name = if name.is_empty() { "Word".into() } else { name };
        let by = By { name, date: date(attr(node, "date")) };
        if let Some(known) = self.bys.get(&by) {
            return known.clone();
        }
        let by = Arc::new(by);
        self.bys.insert(by.clone());
        by
    }

    /// The state of what is in an element that tracks a change, inside of another such one.
    fn state(&mut self, node: Xml, around: &State) -> State {
        let by = self.by(node);
        if self.stamp.is_ours(&by) {
            // It was open when the document was exported, and it is known here.
            return around.clone();
        }
        match (node.tag_name().name(), around) {
            (_, State::Never) | ("del" | "moveFrom", State::New(_)) => State::Never,
            ("del" | "moveFrom", _) => State::Gone(by),
            (_, State::Gone(_)) => State::Never,
            _ => State::New(by),
        }
    }

    fn blocks(&mut self, node: Xml, around: &Around) {
        if around.depth > DEEPEST {
            return;
        }
        for child in node.children().filter(Xml::is_element) {
            let deeper = || Around { depth: around.depth + 1, ..around.clone() };
            match child.tag_name().name() {
                "p" => self.paragraph(child, &deeper()),
                "tc" => {
                    self.cells += 1;
                    let outer = self.cell.replace(self.cells);
                    self.blocks(child, &deeper());
                    self.cell = outer;
                }
                "trPr" => {
                    self.out.rows += usize::from(
                        ["ins", "del"].iter().any(|name| self::child(child, name).is_some()),
                    );
                }
                "ins" | "del" | "moveTo" | "moveFrom" => {
                    let state = self.state(child, &around.state);
                    self.blocks(child, &Around { state, ..deeper() });
                }
                "tbl" | "tr" | "sdt" | "sdtContent" | "customXml" | "smartTag" => {
                    self.blocks(child, &deeper());
                }
                "commentRangeStart" | "commentRangeEnd" => self.comment(child),
                _ => {}
            }
        }
    }

    fn here(&self) -> Place {
        let para = self.out.paras.len();
        (para, 0)
    }

    fn comment(&mut self, node: Xml) {
        let here = self.here();
        self.comment_at(node, here);
    }

    fn comment_at(&mut self, node: Xml, here: Place) {
        let id = attr(node, "id").unwrap_or_default().to_owned();
        match node.tag_name().name() {
            "commentRangeStart" => {
                self.starts.insert(id, here);
            }
            "commentRangeEnd" => {
                let start = self.starts.get(&id).copied().unwrap_or(here);
                self.places.insert(id, (start, here));
            }
            // A comment with no range is on the place itself.
            _ => {
                self.places.entry(id).or_insert((here, here));
            }
        }
    }

    fn bookmark(&mut self, node: Xml) {
        self.stamp.read(attr(node, "name").unwrap_or_default());
    }

    fn paragraph(&mut self, node: Xml, around: &Around) {
        let start = self.start.take().unwrap_or_default();
        let mut para = Para { cell: self.cell, end: around.state.clone(), ..start };
        let about = child(node, "pPr");
        if let Some(about) = about {
            let style = value(about, "pStyle").unwrap_or_default();
            para.heading = self.about.headings.get(style).copied().unwrap_or(0);
            para.is_framed =
                child(about, "pBdr").is_some_and(|border| child(border, "left").is_some());
            para.indent = child(about, "ind")
                .map(|indent| {
                    ["left", "start", "hanging"]
                        .map(|name| attr(indent, name).unwrap_or_default())
                        .join(" ")
                })
                .unwrap_or_default();
            para.list = child(about, "numPr").and_then(|list| {
                let id = value(list, "numId").filter(|id| *id != "0")?;
                let level = value(list, "ilvl").and_then(|level| level.parse().ok()).unwrap_or(0);
                let is_ordered = self.about.ordered.contains(&(id.to_owned(), level));
                Some(List { level, is_ordered })
            });
            let mark = child(about, "rPr");
            let changes = mark.into_iter().flat_map(|mark| mark.children());
            for change in changes.filter(Xml::is_element) {
                if matches!(change.tag_name().name(), "ins" | "del" | "moveTo" | "moveFrom") {
                    para.end = self.state(change, &para.end);
                }
            }
            self.out.looks += usize::from(child(about, "pPrChange").is_some());
        }
        let mut spot = Spot { key: None, inside: None };
        spot.inside = match about {
            Some(about) => Some(about.range().end),
            None => node.first_child().map(|child| child.range().start),
        };
        self.inline(node, around, &mut para, &mut spot);
        if para.end == State::Never {
            self.start = Some(para);
            return;
        }
        // The box of a task is no text of its item.
        if let [mark, space, ..] = &mut para.chars[..]
            && matches!(mark.char, '☐' | '☒' | '☑')
            && space.char == ' '
            && para.list.is_none()
        {
            (mark.char, space.char) = (OBJECT, OBJECT);
        }
        self.out.paras.push(para);
        self.spots.push(spot);
    }

    fn inline(&mut self, node: Xml, around: &Around, para: &mut Para, spot: &mut Spot) {
        if around.depth > DEEPEST {
            return;
        }
        for child in node.children().filter(Xml::is_element) {
            let deeper = || Around { depth: around.depth + 1, ..around.clone() };
            match child.tag_name().name() {
                "r" => self.run(child, around, para),
                "ins" | "del" | "moveTo" | "moveFrom" => {
                    let state = self.state(child, &around.state);
                    self.inline(child, &Around { state, ..deeper() }, para, spot);
                }
                "hyperlink" => {
                    let link = attr(child, "id").and_then(|id| self.about.links.get(id).cloned());
                    self.inline(child, &Around { link, ..deeper() }, para, spot);
                }
                "bookmarkStart" => {
                    let name = child.attributes().find(|attr| attr.name() == "name");
                    let Some(name) = name else { continue };
                    if let Some(key) = Key::read(name.value()) {
                        // Of two paragraphs that were joined, the first.
                        if para.key.is_none() {
                            para.key = Some(key);
                            spot.key = Some(name.range_value());
                        }
                        para.is_ours = true;
                    } else if let Some(hash) = Key::part(name.value()) {
                        para.is_ours = true;
                        para.part = Some(hash.into());
                    }
                }
                "commentRangeStart" | "commentRangeEnd" => {
                    let here = (self.out.paras.len(), para.chars.len());
                    self.comment_at(child, here);
                }
                "oMath" | "oMathPara" => add(para, OBJECT, &around.state, &Arc::default()),
                "sdt" | "sdtContent" | "smartTag" | "fldSimple" | "customXml" | "dir" | "bdo" => {
                    self.inline(child, &deeper(), para, spot);
                }
                _ => {}
            }
        }
    }

    fn run(&mut self, node: Xml, around: &Around, para: &mut Para) {
        let mut look = Look { link: around.link.clone(), ..Look::default() };
        let mut state = around.state.clone();
        if let Some(about) = child(node, "rPr") {
            let font =
                child(about, "rFonts").and_then(|font| attr(font, "ascii")).unwrap_or_default();
            let font = font.to_ascii_lowercase();
            look.bold = is_on(about, "b");
            look.italic = is_on(about, "i");
            look.strike = is_on(about, "strike");
            look.code =
                ["mono", "courier", "consol", "menlo"].iter().any(|name| font.contains(name));
            for change in about
                .children()
                .filter(|node| node.has_tag_name_of("ins") || node.has_tag_name_of("del"))
            {
                state = self.state(change, &state);
            }
            self.out.looks += usize::from(child(about, "rPrChange").is_some());
        }
        let look = Arc::new(look);
        for child in node.children().filter(Xml::is_element) {
            match child.tag_name().name() {
                "t" | "delText" => {
                    let text = child.text().unwrap_or_default();
                    // A line that ends in the text goes on, as in Markdown.
                    let chars = text.chars().map(|char| if char == '\n' { ' ' } else { char });
                    chars.for_each(|char| add(para, char, &state, &look));
                }
                "tab" | "ptab" => add(para, '\t', &state, &look),
                "br" | "cr" => add(para, '\n', &state, &look),
                "noBreakHyphen" => add(para, '\u{2011}', &state, &look),
                "drawing" | "pict" | "object" | "sym" | "AlternateContent"
                | "footnoteReference" | "endnoteReference" => add(para, OBJECT, &state, &look),
                "commentReference" => {
                    let here = (self.out.paras.len(), para.chars.len());
                    self.comment_at(child, here);
                }
                _ => {}
            }
        }
    }
}

fn add(para: &mut Para, char: char, state: &State, look: &Arc<Look>) {
    if *state == State::Never {
        return;
    }
    para.chars.push(Char { char, state: state.clone(), look: look.clone() });
}

/// A time as the file has it, without parts of a second, or nothing when there is no such time.
fn date(text: Option<&str>) -> String {
    let text = text.unwrap_or_default().trim();
    let Some((time, zone)) = text.split_at_checked(19).filter(|_| text.is_ascii()) else {
        return String::new();
    };
    let digits = |time: &str, shape: &str| {
        time.len() == shape.len()
            && time.bytes().zip(shape.bytes()).all(|(byte, shape)| match shape {
                b'0' => byte.is_ascii_digit(),
                shape => byte == shape,
            })
    };
    let number = |at: Range<usize>| time[at].parse::<u32>().unwrap_or(0);
    if !digits(time, "0000-00-00T00:00:00") {
        return String::new();
    }
    let (year, month, day) = (number(0..4), number(5..7), number(8..10));
    let is_leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 => 28 + u32::from(is_leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    let is_time = number(11..13) < 24 && number(14..16) < 60 && number(17..19) < 60;
    if year == 0 || day == 0 || day > days || !is_time {
        return String::new();
    }
    let zone = zone.trim_start_matches(|char: char| char == '.' || char.is_ascii_digit());
    let is_zone = zone.get(1..).is_some_and(|zone| digits(zone, "00:00") && zone < "15");
    if is_zone && zone.starts_with(['+', '-']) {
        format!("{time}{zone}")
    } else {
        format!("{time}Z")
    }
}

/// The text of the document part, with where its paragraphs are in the file.
pub fn read_body(xml: &str) -> Option<(Returned, Vec<Spot>)> {
    let parsed = parse(xml)?;
    let mut reader = Reader::default();
    reader.body(&parsed);
    Some((reader.out, reader.spots))
}

impl Reader {
    fn body(&mut self, xml: &Document) {
        // The stamps are in the first paragraph, and what they say counts for all of the text.
        for mark in xml.descendants().filter(|node| node.has_tag_name_of("bookmarkStart")) {
            self.bookmark(mark);
        }
        if let Some(body) = child(xml.root_element(), "body") {
            self.blocks(body, &Around { state: State::Kept, link: None, depth: 0 });
        }
        if let Some(para) = self.start.take().filter(|para| !para.chars.is_empty()) {
            self.out.paras.push(Para { end: State::Kept, ..para });
        }
    }
}

fn comment_text(node: Xml) -> String {
    let paras = node.descendants().filter(|node| node.has_tag_name_of("p"));
    let text = |para: Xml| {
        let mut text = String::new();
        for part in para.descendants().filter(Xml::is_element) {
            match part.tag_name().name() {
                "t" => text.push_str(part.text().unwrap_or_default()),
                "br" | "cr" => text.push('\n'),
                "tab" => text.push(' '),
                _ => {}
            }
        }
        text.trim().to_owned()
    };
    let paras: Vec<_> = paras.map(text).filter(|text| !text.is_empty()).collect();
    paras.join("\n\n")
}

/// Read a Word document. The error is in words for people.
pub fn read(bytes: &[u8]) -> Result<Returned, &'static str> {
    const NONE: &str = "This is not a Word document that can be read. Ask for a copy saved as .docx, without a password.";
    let is_wanted = |name: &str| name.ends_with(".xml") || name.ends_with(".rels");
    let files = unzip(bytes, is_wanted, MOST).ok_or(NONE)?;
    let mut parts = HashMap::new();
    for (name, data) in &files {
        parts.insert(&**name, String::from_utf8_lossy(data));
    }
    let part =
        |name: &str| parts.get(name).and_then(|text| parse(text.trim_start_matches('\u{feff}')));
    // Other programs give the parts other names, so they are found the way the file says.
    let related = |from: &str| -> HashMap<String, String> {
        let (folder, name) = from.rsplit_once('/').unwrap_or(("", from));
        let place = |folder: &str, name: &str| {
            if folder.is_empty() { name.into() } else { format!("{folder}/{name}") }
        };
        let Some(xml) = part(&place(folder, &format!("_rels/{name}.rels"))) else {
            return HashMap::new();
        };
        let links = xml.descendants().filter_map(|link| {
            let kind = attr(link, "Type")?.rsplit('/').next()?;
            let target = attr(link, "Target")?;
            let path = target.strip_prefix('/').map_or_else(|| place(folder, target), Into::into);
            Some((kind.to_owned(), path))
        });
        links.collect()
    };
    let main = related("").remove("officeDocument").unwrap_or_else(|| "word/document.xml".into());
    let others = related(&main);
    let other = |kind: &str| part(others.get(kind)?);
    let links = {
        let (folder, name) = main.rsplit_once('/').unwrap_or(("", &main));
        part(format!("{folder}/_rels/{name}.rels").trim_start_matches('/'))
    };
    let mut reader = Reader::default();
    if let Some(xml) = other("styles") {
        reader.about.styles(&xml);
    }
    if let Some(xml) = other("numbering") {
        reader.about.numbering(&xml);
    }
    if let Some(xml) = &links {
        reader.about.relations(xml);
    }
    let body = part(&main).ok_or(NONE)?;
    reader.body(&body);
    if let Some(links) = &links {
        let folder = main.rsplit_once('/').map_or("", |(folder, _)| folder);
        for (id, sent) in charts::sent(body.root_element()) {
            let mut links = links.descendants().filter(|link| attr(*link, "Id") == Some(&*id));
            let Some(target) = links.find_map(|link| attr(link, "Target")) else { continue };
            let path =
                target.strip_prefix('/').map_or_else(|| format!("{folder}/{target}"), Into::into);
            let chart = part(path.trim_start_matches('/'));
            let chart = chart.and_then(|xml| charts::changed(xml.root_element(), &sent));
            reader.out.charts.extend(chart);
        }
    }
    if let Some(xml) = other("footnotes") {
        for change in xml.descendants().filter(Xml::is_element) {
            let is_change =
                matches!(change.tag_name().name(), "ins" | "del" | "moveTo" | "moveFrom");
            if is_change && reader.state(change, &State::Kept) != State::Kept {
                reader.out.footnotes += 1;
            }
        }
    }
    if let Some(xml) = other("settings") {
        reader.out.is_tracking = is_on(xml.root_element(), "trackRevisions");
    }
    if let Some(xml) = part("docProps/core.xml") {
        let text = |name: &str| child(xml.root_element(), name).and_then(|node| node.text());
        let name = text("lastModifiedBy").unwrap_or_default().trim();
        let name = if ["", "Un-named", "doc-canvas"].contains(&name) { "Word" } else { name };
        let name = name.chars().take(100).collect();
        reader.out.saved = By { name, date: date(text("modified")) };
    }
    if let Some(xml) = other("comments") {
        let mut ids: HashMap<String, usize> = HashMap::new();
        for node in xml.descendants().filter(|node| node.has_tag_name_of("comment")) {
            let by = (*reader.by(node)).clone();
            let id = attr(node, "id").unwrap_or_default();
            let place = reader.places.get(id).copied();
            let at = reader.out.notes.len();
            // Threads are known by the last paragraph of each comment.
            let last = node.descendants().rfind(|node| node.has_tag_name_of("p"));
            if let Some(id) = last.and_then(|para| attr(para, "paraId")) {
                ids.insert(id.to_ascii_uppercase(), at);
            }
            reader.out.notes.push(Note { by, text: comment_text(node), place, ..Note::default() });
        }
        let more = main.rsplit_once('/').map_or("", |(folder, _)| folder);
        let more =
            other("commentsExtended").or_else(|| part(&format!("{more}/commentsExtended.xml")));
        if let Some(more) = more {
            for about in more.descendants().filter(|node| node.has_tag_name_of("commentEx")) {
                let find = |name| ids.get(&attr(about, name)?.to_ascii_uppercase()).copied();
                let Some(at) = find("paraId") else { continue };
                reader.out.notes[at].parent = find("paraIdParent").filter(|parent| *parent != at);
                reader.out.notes[at].is_done = matches!(attr(about, "done"), Some("1" | "true"));
            }
        }
    }
    reader.out.sent = std::mem::take(&mut reader.stamp.blocks);
    Ok(reader.out)
}
