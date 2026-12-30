//! A whole document as pictures of its pages, so that Claude sees what a reader sees: how much text there is
//! before the first picture, what stands beside what, how large it is, and where a page ends. The sizes are
//! those of an export on A4 paper (`packages/export/src/styles.ts`). It is set in the font of the diagrams.

use std::collections::HashMap;
use std::fmt::Write;

use base64::Engine as _;
use canvas_engine::embed::xml_escape;
use canvas_engine::render::Fonts;
use doc_model::Node;

/// What A4 paper has room for between its margins, in the pixels of a print.
const PAPER: (f32, f32) = (673.0, 987.0);
const EDGE: f32 = 48.0;
pub const WIDTH: f32 = PAPER.0 + 2.0 * EDGE;
const BODY: f32 = 11.0 * 4.0 / 3.0;
/// The size of code and the height of its lines, in parts of that.
const CODE: (f32, f32) = (14.0, 1.55);

/// A picture in the document, with its size.
pub struct Picture {
    /// `image/svg+xml` or another kind.
    pub mime: &'static str,
    pub data: Vec<u8>,
    pub width: f32,
    pub height: f32,
}

/// What a block that is drawn shows.
pub enum Shown {
    Picture(Picture),
    /// It cannot be drawn here: what to say in its place.
    Words(String),
}

/// One page.
pub struct Sheet {
    pub svg: String,
    /// How much of the page it fills, from 0 to 1.
    pub full: f32,
    /// The blocks on it that are pictures, diagrams, charts and parts of other files, by id and kind.
    pub shows: Vec<(String, &'static str)>,
}

pub struct Sheets {
    pub sheets: Vec<Sheet>,
    /// Some characters that the font does not have, such as those of Chinese.
    pub missing: String,
}

struct Colours {
    ground: &'static str,
    sunken: &'static str,
    text: &'static str,
    muted: &'static str,
    border: &'static str,
    strong: &'static str,
    accent: &'static str,
    highlight: &'static str,
    /// Note, tip, important, warning and caution.
    callouts: [&'static str; 5],
}

const LIGHT: Colours = Colours {
    ground: "#ffffff",
    sunken: "#f1efea",
    text: "#1f1e1c",
    muted: "#5f5c55",
    border: "#e3e0d9",
    strong: "#c9c5bc",
    accent: "#2b5a87",
    highlight: "#fdf1a8",
    callouts: ["#2b5a87", "#1d6b3f", "#6b3fa0", "#8a5a00", "#a1312b"],
};
const DARK: Colours = Colours {
    ground: "#1e1e1c",
    sunken: "#191918",
    text: "#ecebe7",
    muted: "#aeaba3",
    border: "#34332f",
    strong: "#4a4943",
    accent: "#8db8e6",
    highlight: "#544a14",
    callouts: ["#8db8e6", "#7fd3a0", "#c3a6ec", "#e8c063", "#f19a92"],
};

/// How letters look.
#[derive(Clone, Copy, PartialEq)]
struct Look {
    size: f32,
    /// The height of a line of text, in parts of the size.
    leading: f32,
    bold: bool,
    italic: bool,
    colour: &'static str,
    ground: Option<&'static str>,
    underline: bool,
    strike: bool,
}

/// A word, or the space between two, or the end of a line.
struct Word {
    text: String,
    look: Look,
    width: f32,
}

/// Something that was drawn, and where it starts and ends. A page does not end inside of it, unless it
/// is `long`: the ground under other parts.
struct Part {
    top: f32,
    bottom: f32,
    svg: String,
    is_long: bool,
}

/// How wide the letters of the font are, in parts of the size.
struct Letters {
    fonts: Fonts,
    known: HashMap<(char, bool), Option<f32>>,
}

impl Letters {
    fn width(&mut self, letter: char, bold: bool) -> Option<f32> {
        let fonts = &self.fonts;
        *self.known.entry((letter, bold)).or_insert_with(|| {
            let db = fonts.database();
            let weight = if bold { 600 } else { 400 };
            let face = db.faces().find(|face| face.weight.0 == weight).or(db.faces().next())?;
            db.with_face_data(face.id, |data, index| {
                let face = ttf_parser::Face::parse(data, index).ok()?;
                let glyph = face.glyph_index(letter)?;
                Some(f32::from(face.glyph_hor_advance(glyph)?) / f32::from(face.units_per_em()))
            })?
        })
    }
}

struct Page<'a> {
    parts: Vec<Part>,
    /// Where the next line begins.
    y: f32,
    colours: &'static Colours,
    letters: Letters,
    missing: String,
    shown: &'a dyn Fn(&Node) -> Shown,
    /// The blocks that are drawn, with where they are.
    shows: Vec<(f32, String, &'static str)>,
}

/// Draw all of a document. `shown` gives the pictures, charts and diagrams in it.
pub fn draw(doc: &Node, dark: bool, fonts: &Fonts, shown: &dyn Fn(&Node) -> Shown) -> Sheets {
    let colours = if dark { &DARK } else { &LIGHT };
    let letters = Letters { fonts: fonts.clone(), known: HashMap::new() };
    let mut page = Page {
        parts: Vec::new(),
        y: EDGE,
        colours,
        letters,
        missing: String::new(),
        shown,
        shows: Vec::new(),
    };
    // Notes stand at the end, wherever they are in the file.
    let (notes, blocks): (Vec<_>, Vec<_>) =
        doc.children().iter().partition(|block| block.name() == "footnoteDef");
    page.blocks(&blocks, EDGE, WIDTH - EDGE, page.body());
    page.notes(&notes);
    page.sheets()
}

impl Page<'_> {
    fn body(&self) -> Look {
        Look {
            size: BODY,
            leading: 1.65,
            bold: false,
            italic: false,
            colour: self.colours.text,
            ground: None,
            underline: false,
            strike: false,
        }
    }

    fn blocks(&mut self, blocks: &[&Node], left: f32, right: f32, look: Look) {
        for (index, block) in blocks.iter().enumerate() {
            if index > 0 {
                self.y += match (block.name(), blocks[index - 1].name()) {
                    ("heading", _) => size_of_heading(block) * 2.0,
                    (_, "heading") => size_of_heading(blocks[index - 1]) * 0.6,
                    ("horizontalRule", _) | (_, "horizontalRule") => look.size * 2.2,
                    _ => look.size * 1.1,
                };
            }
            let top = self.y;
            self.block(block, left, right, look);
            // These go to the next page as a whole, unless they are longer than one.
            let is_whole = matches!(block.name(), "codeBlock" | "blockquote" | "callout" | "table");
            if is_whole && self.y - top <= PAPER.1 {
                self.part(top, self.y, String::new());
            }
        }
    }

    fn block(&mut self, block: &Node, left: f32, right: f32, look: Look) {
        let inside: Vec<&Node> = block.children().iter().collect();
        match block.name() {
            "heading" => {
                let size = size_of_heading(block);
                let muted = block.attrs().get("level").and_then(|level| level.as_u64()) == Some(6);
                let colour = if muted { self.colours.muted } else { look.colour };
                let first = self.parts.len();
                self.text(block, left, right, Look { size, bold: true, colour, ..look }, 1.25);
                // It stays with what comes after it.
                for part in &mut self.parts[first..] {
                    part.bottom += 3.0 * BODY;
                }
            }
            "codeBlock" => {
                let top = self.y;
                let look = Look { size: CODE.0, ..look };
                self.y += CODE.0 * 0.9;
                if !block.attrs().text("language").is_empty() {
                    // Its name stands above it.
                    self.y += 11.0 * 1.6;
                }
                for line in block.all_text().lines() {
                    let words = self.words_of(line, look);
                    self.lines(words, left + 16.0, right - 16.0, look, CODE.1);
                }
                self.y += CODE.0 * 0.9;
                self.ground(left, right, top, self.colours.sunken, 1.0, 6.0);
            }
            "blockquote" => {
                let top = self.y;
                let look = Look { colour: self.colours.muted, ..look };
                self.blocks(&inside, left + 19.0, right, look);
                self.ground(left, left + 3.0, top, self.colours.strong, 1.0, 0.0);
            }
            "callout" => self.callout(block, &inside, left, right, look),
            "bulletList" | "orderedList" | "taskList" => self.list(block, left, right, look),
            "table" => self.table(block, left, right, look),
            "horizontalRule" => {
                let (y, colour) = (self.y, self.colours.border);
                let line = format!(r#"<path d="M{left} {y}H{right}" stroke="{colour}"/>"#);
                self.part(y, y + 1.0, line);
                self.y += 1.0;
            }
            "details" => {
                let is_open =
                    block.attrs().get("open").and_then(|open| open.as_bool()) == Some(true);
                for part in inside {
                    if part.name() == "detailsSummary" {
                        let look = Look { bold: true, ..look };
                        // The font has no triangle.
                        let (y, fill) = (self.y + look.size * 0.825, self.colours.muted);
                        let shape = if is_open { "m-1 -3h10l-5 7z" } else { "m0 -5v10l7 -5z" };
                        let mark = format!(r#"<path d="M{left} {y}{shape}" fill="{fill}"/>"#);
                        self.part(self.y, y, mark);
                        self.text(part, left + 20.0, right, look, 1.65);
                    } else if is_open {
                        self.y += look.size * 0.6;
                        let blocks: Vec<_> = part.children().iter().collect();
                        self.blocks(&blocks, left + 20.0, right, look);
                    }
                }
            }
            "image" | "diagram" | "chart" | "embed" | "blockMath" => self.show(block, left, right),
            "rawBlock" => {
                let look = Look { size: CODE.0, colour: self.colours.muted, ..look };
                for line in block.attrs().text("source").lines() {
                    let words = self.words_of(line, look);
                    self.lines(words, left, right, look, CODE.1);
                }
            }
            _ if block.is_textblock() => self.text(block, left, right, look, look.leading),
            _ => self.blocks(&inside, left, right, look),
        }
    }

    fn callout(&mut self, block: &Node, inside: &[&Node], left: f32, right: f32, look: Look) {
        let kind = block.attrs().text("kind");
        let names = ["note", "tip", "important", "warning", "caution"];
        let at = names.iter().position(|name| *name == kind).unwrap_or(0);
        let colour = self.colours.callouts[at];
        let top = self.y;
        self.y += 11.0;
        let title = Look { size: 13.6, bold: true, colour, ..look };
        let name = ["Note", "Tip", "Important", "Warning", "Caution"][at];
        let words = self.words_of(name, title);
        self.lines(words, left + 19.0, right - 16.0, title, 1.2);
        self.y += 5.4;
        self.blocks(inside, left + 19.0, right - 16.0, look);
        self.y += 11.0;
        self.ground(left, right, top, colour, 0.07, 6.0);
        self.ground(left, left + 3.0, top, colour, 1.0, 0.0);
    }

    fn list(&mut self, list: &Node, left: f32, right: f32, look: Look) {
        let is_loose = list.attrs().get("spread").and_then(|own| own.as_bool()) == Some(true);
        let start = list.attrs().get("start").and_then(|start| start.as_i64()).unwrap_or(1);
        for (index, item) in list.children().iter().enumerate() {
            if index > 0 && is_loose {
                self.y += look.size * 0.35;
            }
            let own = |name: &str| item.attrs().get(name).and_then(|value| value.as_bool());
            let checked = own("checked").filter(|_| own("plain") != Some(true));
            let muted = Look { colour: self.colours.muted, ..look };
            let indent = left + 24.0;
            let (top, first) = (self.y, self.parts.len());
            if let Some(checked) = checked {
                let (y, colours) = (self.y + (look.size * look.leading - 17.0) / 2.0, self.colours);
                let fill = if checked { colours.accent } else { colours.ground };
                let line = if checked { colours.accent } else { colours.strong };
                let mut svg = format!(
                    r#"<rect x="{left}" y="{y}" width="16" height="16" rx="4" fill="{fill}" stroke="{line}" stroke-width="1.5"/>"#
                );
                if checked {
                    let (x, y, tick) = (left + 4.0, y + 8.0, colours.ground);
                    let _ = write!(
                        svg,
                        r#"<path d="M{x} {y}l3 3l5.5 -6" fill="none" stroke="{tick}" stroke-width="2"/>"#
                    );
                }
                self.part(y, y + 17.0, svg);
            } else {
                let mark = match list.name() {
                    "orderedList" => format!("{}.", start + index as i64),
                    _ => "•".into(),
                };
                let words = self.words_of(&mark, muted);
                self.lines(words, left, indent + 20.0, muted, muted.leading);
                self.y = top;
            }
            let look = if checked == Some(true) { Look { strike: true, ..muted } } else { look };
            for (index, block) in item.children().iter().enumerate() {
                if index > 0 && is_loose {
                    self.y += look.size * 0.35;
                }
                self.block(block, indent, right, look);
            }
            if self.parts.len() == first + 1 {
                self.y = self.y.max(top + look.size * look.leading);
            }
        }
    }

    fn table(&mut self, table: &Node, left: f32, right: f32, look: Look) {
        const PAD: f32 = 10.5;
        const ABOVE: f32 = 6.75;
        let look = Look { size: 15.0, leading: 1.45, ..look };
        let columns = table.children().iter().map(|row| row.children().len()).max().unwrap_or(1);
        // The width of the longest word and that of all words, in each column.
        let mut sizes = vec![(72.0_f32, 72.0_f32); columns.max(1)];
        for row in table.children() {
            for (cell, (least, most)) in row.children().iter().zip(&mut sizes) {
                for block in cell.children() {
                    let bold = look.bold || cell.name() == "tableHeader";
                    let words = self.words(block, Look { bold, ..look });
                    let all: f32 = words.iter().map(|word| word.width).sum();
                    let longest = words.iter().map(|word| word.width).fold(0.0, f32::max);
                    *least = least.max(longest + 2.0 * PAD);
                    *most = most.max(all + 2.0 * PAD + 1.0);
                }
            }
        }
        let room = right - left;
        let sum = |which: fn(&(f32, f32)) -> f32| sizes.iter().map(which).sum::<f32>();
        let (least, most) = (sum(|size| size.0), sum(|size| size.1));
        // As a browser does: what is left over goes to those that want more.
        let widths: Vec<f32> = sizes
            .iter()
            .map(|(low, high)| match most > least {
                _ if most <= room => high * room / most,
                true if least < room => low + (high - low) * (room - least) / (most - least),
                _ => low * room / least,
            })
            .collect();
        for row in table.children() {
            let (top, first) = (self.y, self.parts.len());
            let mut bottom = top;
            let mut x = left;
            for (cell, width) in row.children().iter().zip(&widths) {
                self.y = top + ABOVE;
                let is_head = cell.name() == "tableHeader";
                let look = Look { bold: look.bold || is_head, ..look };
                let blocks: Vec<_> = cell.children().iter().collect();
                self.blocks(&blocks, x + PAD, x + width - PAD, look);
                bottom = bottom.max(self.y.max(top + ABOVE + look.size * look.leading) + ABOVE);
                x += width;
            }
            // A row is one part, with its lines.
            let mut svg = String::new();
            let mut x = left;
            for (cell, width) in row.children().iter().zip(&widths) {
                let is_head = cell.name() == "tableHeader";
                let fill = if is_head { self.colours.sunken } else { "none" };
                let (high, line) = (bottom - top, self.colours.border);
                let _ = write!(
                    svg,
                    r#"<rect x="{x}" y="{top}" width="{width}" height="{high}" fill="{fill}" stroke="{line}"/>"#
                );
                x += width;
            }
            for part in self.parts.drain(first..) {
                svg.push_str(&part.svg);
            }
            self.part(top, bottom, svg);
            self.y = bottom;
        }
    }

    fn show(&mut self, block: &Node, left: f32, right: f32) {
        let kind = match block.name() {
            "image" => "picture",
            "diagram" => "diagram",
            "chart" => "chart",
            "blockMath" => "formula",
            _ => "part of another file",
        };
        if kind != "formula" {
            self.shows.push((self.y, block.attrs().text("bid").into(), kind));
        }
        let top = self.y;
        let words = match (self.shown)(block) {
            Shown::Picture(picture) => {
                let own = block.attrs().get("width").and_then(|width| width.as_f64());
                let natural = own.map_or(picture.width, |own| own as f32);
                // Drawings take all of the page, and pictures no more than their size.
                let is_drawn = matches!(kind, "diagram" | "chart");
                let width = if is_drawn { right - left } else { natural.min(right - left) };
                let height = width * picture.height / picture.width.max(1.0);
                let x = left + (right - left - width) / 2.0;
                let data = base64::engine::general_purpose::STANDARD.encode(&picture.data);
                let svg = format!(
                    r#"<image x="{x}" y="{top}" width="{width}" height="{height}" href="data:{};base64,{data}"/>"#,
                    picture.mime
                );
                self.part(top, top + height, svg);
                self.y += height;
                return;
            }
            Shown::Words(words) => words,
        };
        let look = Look { size: 15.0, colour: self.colours.muted, ..self.body() };
        self.y += 14.0;
        let first = self.parts.len();
        let words = self.words_of(&words, look);
        self.lines(words, left + 16.0, right - 16.0, look, 1.5);
        self.y += 14.0;
        let (wide, high, line) = (right - left, self.y - top, self.colours.strong);
        let mut svg = format!(
            r#"<rect x="{left}" y="{top}" width="{wide}" height="{high}" rx="6" fill="none" stroke="{line}" stroke-dasharray="4 4"/>"#
        );
        for part in self.parts.drain(first..) {
            svg.push_str(&part.svg);
        }
        self.part(top, self.y, svg);
    }

    fn notes(&mut self, notes: &[&Node]) {
        if notes.is_empty() {
            return;
        }
        let (y, look) = (self.y + 32.0, Look { size: 15.0, ..self.body() });
        let look = Look { colour: self.colours.muted, ..look };
        let line =
            format!(r#"<path d="M{EDGE} {y}H{}" stroke="{}"/>"#, WIDTH - EDGE, self.colours.border);
        self.part(y, y + 1.0, line);
        self.y = y + 16.0;
        for note in notes {
            let top = self.y;
            let words = self.words_of(note.attrs().text("label"), look);
            self.lines(words, EDGE, EDGE + 40.0, look, 1.5);
            self.y = top;
            let blocks: Vec<_> = note.children().iter().collect();
            self.blocks(&blocks, EDGE + 40.0, WIDTH - EDGE, look);
            self.y += 6.0;
        }
    }

    /* ---- words ---- */

    fn text(&mut self, block: &Node, left: f32, right: f32, look: Look, leading: f32) {
        let words = self.words(block, look);
        self.lines(words, left, right, look, leading);
    }

    /// The words in a block of text.
    fn words(&mut self, block: &Node, look: Look) -> Vec<Word> {
        let mut words = Vec::new();
        for node in block.children() {
            let mut look = look;
            for mark in node.marks() {
                match mark.name() {
                    "bold" => look.bold = true,
                    "italic" => look.italic = true,
                    "strike" => look.strike = true,
                    "code" => {
                        look.ground = Some(self.colours.sunken);
                        look.size *= 0.92;
                    }
                    "highlight" => look.ground = Some(self.colours.highlight),
                    "link" => {
                        look.colour = self.colours.accent;
                        look.underline = true;
                    }
                    _ => {}
                }
            }
            let text = |name: &str| node.attrs().text(name).to_owned();
            match node.name() {
                "text" => words.extend(self.words_of(node.text(), look)),
                "hardBreak" => words.push(Word { text: "\n".into(), look, width: 0.0 }),
                "inlineMath" => {
                    look.italic = true;
                    words.extend(self.words_of(&text("latex"), look));
                }
                "footnoteRef" => {
                    let look = Look { size: look.size * 0.75, colour: self.colours.accent, ..look };
                    words.extend(self.words_of(&text("label"), look));
                }
                // A tag draws nothing itself, and a picture in a sentence is named.
                "rawInline" if text("format") != "html" => {
                    let source = text("source");
                    let name = source.strip_prefix("![").and_then(|rest| rest.split(']').next());
                    let name = name.map_or(source.clone(), |name| format!("[{name}]"));
                    let look = Look { colour: self.colours.muted, ..look };
                    words.extend(self.words_of(&name, look));
                }
                _ => {}
            }
        }
        words
    }

    fn words_of(&mut self, text: &str, look: Look) -> Vec<Word> {
        let text = text.replace('\n', " ").replace('\t', "  ");
        let mut words: Vec<Word> = Vec::new();
        // A picture cannot have control characters, and a reader does not see them.
        for letter in text.chars().filter(|letter| !letter.is_control()) {
            let width = self.letters.width(letter, look.bold);
            if width.is_none() && !self.missing.contains(letter) {
                self.missing.push(letter);
            }
            let width = width.unwrap_or(1.0) * look.size;
            // Chinese and Japanese have no spaces, and a line can end after each letter.
            let is_alone = letter == ' ' || letter >= '\u{2e80}';
            match words.last_mut() {
                Some(word) if !is_alone && word.text != " " && !word.text.ends_with('-') => {
                    word.text.push(letter);
                    word.width += width;
                }
                _ => words.push(Word { text: letter.into(), look, width }),
            }
        }
        words
    }

    /// Set words in lines, from where the page is.
    fn lines(&mut self, words: Vec<Word>, left: f32, right: f32, look: Look, leading: f32) {
        let room = (right - left).max(1.0);
        let mut lines: Vec<Vec<Word>> = vec![Vec::new()];
        let mut used = 0.0;
        let mut words = words.into_iter().collect::<std::collections::VecDeque<_>>();
        while let Some(word) = words.pop_front() {
            if word.text == "\n" {
                lines.push(Vec::new());
                used = 0.0;
                continue;
            }
            let line = lines.last_mut().expect("there is one");
            if used + word.width > room && word.text != " " {
                if line.is_empty() {
                    // A word that is longer than a line is broken.
                    let count = word.text.chars().count();
                    let fits = ((count as f32 * room / word.width) as usize).clamp(1, count);
                    if fits < count {
                        let end = word.text.char_indices().nth(fits).map_or(0, |(at, _)| at);
                        let (start, rest) = word.text.split_at(end);
                        let share = fits as f32 / count as f32;
                        let (start, rest) = (start.to_owned(), rest.to_owned());
                        let after = word.width * (1.0 - share);
                        words.push_front(Word { text: rest, look: word.look, width: after });
                        line.push(Word { text: start, look: word.look, width: word.width * share });
                        lines.push(Vec::new());
                        continue;
                    }
                } else {
                    lines.push(Vec::new());
                    used = 0.0;
                    words.push_front(word);
                    continue;
                }
            }
            if word.text != " " || !line.is_empty() {
                used += word.width;
                line.push(word);
            }
        }
        for line in lines {
            let high = look.size * leading;
            let mut svg = String::new();
            let base = self.y + high / 2.0 + look.size * 0.36;
            let mut x = left;
            for same in line.chunk_by(|a, b| a.look == b.look) {
                let look = same[0].look;
                let wide: f32 = same.iter().map(|word| word.width).sum();
                let text: String = same.iter().map(|word| &*word.text).collect();
                self.run(&mut svg, &text, x, base, wide, look);
                x += wide;
            }
            self.part(self.y, self.y + high, svg);
            self.y += high;
        }
    }

    fn run(&self, svg: &mut String, text: &str, x: f32, y: f32, wide: f32, look: Look) {
        let Look { size, colour, .. } = look;
        if let Some(ground) = look.ground {
            let (top, high) = (y - size * 0.95, size * 1.25);
            let _ = write!(
                svg,
                r#"<rect x="{x}" y="{top}" width="{wide}" height="{high}" rx="3" fill="{ground}"/>"#
            );
        }
        let weight = if look.bold { 600 } else { 400 };
        // The font has no italic letters, so they are slanted.
        let slant = if look.italic { " skewX(-10)" } else { "" };
        let _ = write!(
            svg,
            r#"<text xml:space="preserve" transform="translate({x} {y}){slant}" font-family="Inter" font-size="{size}" font-weight="{weight}" fill="{colour}">{}</text>"#,
            xml_escape(text)
        );
        let mut line = |y: f32| {
            let to = x + wide;
            let _ = write!(svg, r#"<path d="M{x} {y}H{to}" stroke="{colour}"/>"#);
        };
        if look.underline {
            line(y + 3.0);
        }
        if look.strike {
            line(y - size * 0.3);
        }
    }

    /* ---- pages ---- */

    fn part(&mut self, top: f32, bottom: f32, svg: String) {
        self.parts.push(Part { top, bottom, svg, is_long: false });
    }

    /// A ground from `top` to where the page is, under everything.
    fn ground(&mut self, left: f32, right: f32, top: f32, fill: &str, opacity: f32, round: f32) {
        let (wide, high) = (right - left, self.y - top);
        let svg = format!(
            r#"<rect x="{left}" y="{top}" width="{wide}" height="{high}" rx="{round}" fill="{fill}" fill-opacity="{opacity}"/>"#
        );
        self.parts.insert(0, Part { top, bottom: self.y, svg, is_long: true });
    }

    fn sheets(self) -> Sheets {
        let last = self.y;
        let mut starts = vec![0.0_f32];
        loop {
            let start = *starts.last().expect("there is one");
            let full = page_after(start);
            if last <= full {
                break;
            }
            // The first line that would be cut goes to the next page, with all that it belongs to.
            let mut cut = full;
            while let Some(part) = self
                .parts
                .iter()
                .find(|part| !part.is_long && part.top < cut - 0.01 && part.bottom > cut + 0.01)
            {
                cut = part.top;
            }
            // One that is as long as a page is cut.
            let cut = if cut < start + PAPER.1 / 4.0 { full } else { cut };
            starts.push(cut);
        }
        let ends = starts.iter().skip(1).copied().chain([last + EDGE]);
        let ground = self.colours.ground;
        let sheets = starts.iter().zip(ends).enumerate().map(|(index, (start, end))| {
            // The first page has its edge in the document itself.
            let top = if index == 0 { 0.0 } else { start - EDGE };
            let is_here = |from: f32, to: f32| from < end - 0.01 && to > start + 0.01;
            let parts = self.parts.iter().filter(|part| is_here(part.top, part.bottom));
            let shows = self.shows.iter().filter(|(y, ..)| *y >= *start && *y < end);
            let high = end - start;
            // The last one ends with the text, and the others show the room that is left on them.
            let bottom = if end > last { end } else { page_after(*start) + EDGE };
            let tall = (bottom - top).max(EDGE).ceil();
            let ends = parts.clone().map(|part| part.bottom.min(end).min(last));
            let filled = ends.fold(EDGE, f32::max);
            let full = (filled - start.max(EDGE)).max(0.0) / PAPER.1;
            let parts: String = parts.map(|part| &*part.svg).collect();
            let svg = format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{tall}" viewBox="0 {top} {WIDTH} {tall}"><rect y="{top}" width="{WIDTH}" height="{tall}" fill="{ground}"/><clipPath id="page"><rect y="{start}" width="{WIDTH}" height="{high}"/></clipPath><g clip-path="url(#page)">{parts}</g></svg>"#
            );
            Sheet { svg, full, shows: shows.map(|(_, id, kind)| (id.clone(), *kind)).collect() }
        });
        Sheets { sheets: sheets.collect(), missing: self.missing }
    }
}

/// Where the page that begins at `start` is full. The first begins with its edge.
fn page_after(start: f32) -> f32 {
    start.max(EDGE) + PAPER.1
}

fn size_of_heading(heading: &Node) -> f32 {
    match heading.attrs().get("level").and_then(|level| level.as_u64()) {
        Some(1) | None => 33.6,
        Some(2) => 24.0,
        Some(3) => 19.5,
        Some(_) => 16.8,
    }
}
