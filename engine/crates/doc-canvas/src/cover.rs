//! The start of a document or of a section as a picture: for its card on the page of every file, and for
//! the files of other canvases that show it.

use std::fmt::Write;

use canvas_engine::embed::xml_escape;
use doc_markdown::Node;

const CARD: Frame = Frame { width: 720.0, height: 450.0, edge: 56.0 };

/// The colours of the design system's surfaces and text: page, words, quiet words, lines.
const LIGHT: [&str; 4] = ["#ffffff", "#1f1e1c", "#5f5c55", "#dedbd3"];
const DARK: [&str; 4] = ["#1e1e1c", "#ecebe7", "#aeaba3", "#3d3d39"];

/// The size of a picture, and the room around the words.
#[derive(Clone, Copy)]
pub struct Frame {
    pub width: f32,
    pub height: f32,
    pub edge: f32,
}

struct Page {
    svg: String,
    frame: Frame,
    colours: [&'static str; 4],
    /// Where the next line begins.
    y: f32,
}

/// How a letter looks beside the others in its block.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Look {
    bold: bool,
    italic: bool,
    code: bool,
}

/// The words of a block, letter by letter.
type Letters = Vec<(char, Look)>;

/// How a block of words is set.
#[derive(Clone, Copy)]
struct Style {
    size: f32,
    bold: bool,
    quiet: bool,
    code: bool,
    /// The room above it.
    above: f32,
}

const BODY: Style = Style { size: 18.0, bold: false, quiet: false, code: false, above: 14.0 };

/// The start of a document as an SVG, or `None` when it has no words.
pub fn draw(doc: &Node, dark: bool) -> Option<String> {
    draw_in(&doc.content, dark, CARD)
}

/// The start of some blocks in a frame, or `None` when they have no words.
pub fn draw_in(blocks: &[Node], dark: bool, frame: Frame) -> Option<String> {
    let colours = if dark { DARK } else { LIGHT };
    let mut page = Page { svg: String::new(), frame, colours, y: frame.edge - BODY.above };
    page.blocks(blocks, frame.edge);
    if page.svg.is_empty() {
        return None;
    }
    let Frame { width, height, .. } = frame;
    if page.is_full() && page.y > height + 1.0 {
        // The last lines fade, so nobody takes the end of the picture for the end of the words.
        let top = height - 64.0;
        let ground = colours[0];
        let _ = write!(
            page.svg,
            r#"<defs><linearGradient id="end" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{ground}" stop-opacity="0"/><stop offset="1" stop-color="{ground}"/></linearGradient></defs><rect x="0" y="{top}" width="{width}" height="64" fill="url(#end)"/>"#
        );
    }
    Some(format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}"><rect width="100%" height="100%" fill="{}"/>{}</svg>"#,
        colours[0], page.svg
    ))
}

impl Page {
    fn right(&self) -> f32 {
        self.frame.width - self.frame.edge
    }

    fn is_full(&self) -> bool {
        self.y > self.frame.height
    }

    fn blocks(&mut self, blocks: &[Node], x: f32) {
        for block in blocks {
            if self.is_full() {
                return;
            }
            let level = || block.attrs.as_ref()?.get("level")?.as_u64();
            match block.kind.as_str() {
                "heading" => {
                    let (size, above) = match level() {
                        Some(1) => (36.0, 14.0),
                        Some(2) => (25.0, 26.0),
                        _ => (20.0, 22.0),
                    };
                    self.words(&letters(block), x, Style { size, above, bold: true, ..BODY });
                }
                "codeBlock" => {
                    let mut above = BODY.above;
                    for line in text(block).lines() {
                        self.words(
                            &plain(line),
                            x,
                            Style { size: 15.0, code: true, quiet: true, above, ..BODY },
                        );
                        above = 0.0;
                    }
                }
                "table" => self.table(block, x),
                "blockquote" => self.blocks(&block.content, x + 24.0),
                "horizontalRule" => {
                    self.y += 22.0;
                    self.rule(x);
                }
                "bulletList" | "orderedList" | "taskList" => {
                    for (i, item) in block.content.iter().enumerate() {
                        if self.is_full() {
                            return;
                        }
                        let own = |name: &str| item.attrs.as_ref()?.get(name)?.as_bool();
                        let checked = own("checked").filter(|_| own("plain") != Some(true));
                        let y = self.y + BODY.above + BODY.size;
                        if let Some(checked) = checked {
                            self.task(x, y, checked);
                        } else {
                            let mark = if block.kind == "orderedList" {
                                format!("{}.", i + 1)
                            } else {
                                "•".into()
                            };
                            self.line(&plain(&mark), x, y, Style { quiet: true, ..BODY });
                        }
                        let before = self.y;
                        self.blocks(&item.content, x + 26.0);
                        // An item with no words yet has its line too.
                        self.y = self.y.max(before + BODY.above + BODY.size * 1.5);
                    }
                }
                _ if block.content.iter().any(|inside| inside.text.is_some()) => {
                    self.words(&letters(block), x, BODY);
                }
                "image" | "diagram" | "chart" | "embed" | "blockMath" => self.gap(block, x),
                _ => self.blocks(&block.content, x),
            }
        }
    }

    /// The box of a task, whose words stand on the line `y`.
    fn task(&mut self, x: f32, y: f32, done: bool) {
        let (top, colour) = (y - 13.0, self.colours[2]);
        let _ = write!(
            self.svg,
            r#"<rect x="{x}" y="{top}" width="14" height="14" rx="3" fill="none" stroke="{colour}" stroke-width="1.5"/>"#
        );
        if done {
            let (x, y) = (x + 3.5, top + 7.0);
            let _ = write!(
                self.svg,
                r#"<path d="M{x} {y}l2.5 3l5 -6" fill="none" stroke="{colour}" stroke-width="1.5"/>"#
            );
        }
    }

    fn table(&mut self, table: &Node, x: f32) {
        self.y += BODY.above;
        let columns = table.content.iter().map(|row| row.content.len()).max().unwrap_or(1).max(1);
        let wide = (self.right() - x) / columns as f32;
        for (i, row) in table.content.iter().enumerate() {
            if self.is_full() {
                return;
            }
            let style = Style { size: 16.0, bold: i == 0, ..BODY };
            for (n, cell) in row.content.iter().enumerate() {
                let first = wrapped(&letters(cell), wide - 16.0, style).swap_remove(0);
                self.line(&first, x + wide * n as f32, self.y + 22.0, style);
            }
            self.y += 32.0;
            self.rule(x);
        }
    }

    fn rule(&mut self, x: f32) {
        let (y, colour) = (self.y, self.colours[3]);
        let _ = write!(
            self.svg,
            r#"<path d="M{x} {y}H{}" stroke="{colour}" stroke-width="1"/>"#,
            self.right()
        );
    }

    /// Says what is there where something is drawn that this does not draw.
    fn gap(&mut self, block: &Node, x: f32) {
        let what = |name: &str| {
            let text = block.attrs.as_ref()?.get(name)?.as_str()?.trim();
            (!text.is_empty()).then_some(text)
        };
        let name = match block.kind.as_str() {
            "image" => "Picture",
            "diagram" => "Diagram",
            "chart" => "Chart",
            "blockMath" => "Formula",
            _ if what("kind").is_some() => "Part of another file",
            _ => "Embedded page",
        };
        // The path of a picture's or a drawing's file says nothing to a person.
        let is_file = matches!(block.kind.as_str(), "image" | "diagram" | "chart");
        let about = what("title").or(what("alt")).or(what("src").filter(|_| !is_file));
        let words = about.map_or(name.into(), |about| format!("{name}: {about}"));
        self.y += BODY.above;
        let (y, wide, [.., line]) = (self.y, self.right() - x, self.colours);
        let _ = write!(
            self.svg,
            r#"<rect x="{x}" y="{y}" width="{wide}" height="52" rx="6" fill="none" stroke="{line}"/>"#
        );
        let style = Style { size: 16.0, quiet: true, ..BODY };
        let first = wrapped(&plain(&words), wide - 32.0, style).swap_remove(0);
        self.line(&first, x + 16.0, y + 32.0, style);
        self.y += 52.0;
    }

    fn words(&mut self, letters: &[(char, Look)], x: f32, style: Style) {
        if letters.iter().all(|(letter, _)| letter.is_whitespace()) {
            return;
        }
        self.y += style.above;
        for line in wrapped(letters, self.right() - x, style) {
            if self.is_full() {
                return;
            }
            self.line(&line, x, self.y + style.size, style);
            self.y += style.size * if style.size > 30.0 { 1.25 } else { 1.5 };
        }
    }

    fn line(&mut self, letters: &[(char, Look)], x: f32, y: f32, style: Style) {
        let colour = self.colours[if style.quiet { 2 } else { 1 }];
        let family = |code: bool| match code {
            true => "JetBrains Mono, monospace",
            false => "Inter, sans-serif",
        };
        let weight = if style.bold { 600 } else { 400 };
        let _ = write!(
            self.svg,
            r#"<text xml:space="preserve" x="{x}" y="{y}" font-family="{}" font-size="{}" font-weight="{weight}" fill="{colour}">"#,
            family(style.code),
            style.size,
        );
        for same in letters.chunk_by(|(_, a), (_, b)| a == b) {
            let look = same[0].1;
            let words = xml_escape(&same.iter().map(|(letter, _)| letter).collect::<String>());
            if look == Look::default() {
                self.svg.push_str(&words);
                continue;
            }
            self.svg.push_str("<tspan");
            if look.bold {
                self.svg.push_str(r#" font-weight="600""#);
            }
            if look.italic {
                self.svg.push_str(r#" font-style="italic""#);
            }
            if look.code {
                let _ = write!(self.svg, r#" font-family="{}""#, family(true));
            }
            let _ = write!(self.svg, ">{words}</tspan>");
        }
        self.svg.push_str("</text>");
    }
}

fn plain(words: &str) -> Letters {
    words.chars().map(|letter| (letter, Look::default())).collect()
}

/// The words in a block and in the blocks inside it.
fn letters(node: &Node) -> Letters {
    let has = |mark: &str| node.marks.iter().any(|own| own.kind == mark);
    let look = Look { bold: has("bold"), italic: has("italic"), code: has("code") };
    let own = node.text.iter().flat_map(|text| text.chars()).map(|letter| (letter, look));
    let mut out: Letters = own.collect();
    for inside in &node.content {
        match inside.kind.as_str() {
            "inlineMath" => {
                let latex = inside.attrs.as_ref().and_then(|own| own.get("latex")?.as_str());
                let look = Look { italic: true, ..Look::default() };
                out.extend(latex.unwrap_or_default().chars().map(|letter| (letter, look)));
            }
            "hardBreak" => out.push((' ', Look::default())),
            _ => out.extend(letters(inside)),
        }
    }
    out
}

/// The words in a block, without their looks.
pub fn text(node: &Node) -> String {
    letters(node).into_iter().map(|(letter, _)| letter).collect()
}

/// About how wide a letter is, in parts of the size. It is near enough for a picture this small.
fn wide((letter, look): (char, Look), style: Style) -> f32 {
    if style.code || look.code {
        return 0.6;
    }
    let wide = match letter {
        'i' | 'j' | 'l' | 'I' | '.' | ',' | ':' | ';' | '\'' | '|' | '!' => 0.29,
        ' ' | 'f' | 't' | 'r' | '(' | ')' | '-' => 0.36,
        'm' | 'w' | 'M' | 'W' | '@' => 0.9,
        'A'..='Z' => 0.7,
        // Letters of Chinese, Japanese and Korean, and emoji, fill a square.
        '\u{1100}'..='\u{11ff}' | '\u{2e80}'..='\u{d7ff}' | '\u{f900}'..='\u{ffff}' => 1.0,
        '\u{1f000}'.. => 1.0,
        _ => 0.58,
    };
    if style.bold || look.bold { wide * 1.05 } else { wide }
}

fn wrapped(words: &[(char, Look)], room: f32, style: Style) -> Vec<Letters> {
    let (mut lines, mut line, mut used) = (Vec::new(), Letters::new(), 0.0);
    let is_space = |(letter, _): &(char, Look)| *letter == ' ';
    // More than this is never on the picture.
    let words = &words[..words.len().min(40_000)];
    for word in words.split_inclusive(is_space) {
        let length = word.iter().map(|one| wide(*one, style)).sum::<f32>() * style.size;
        if used + length > room && !line.iter().all(is_space) {
            lines.push(std::mem::take(&mut line));
            used = 0.0;
        }
        for one in word {
            let length = wide(*one, style) * style.size;
            // A word longer than a line is broken.
            if used + length > room && !is_space(one) {
                lines.push(std::mem::take(&mut line));
                used = 0.0;
            }
            line.push(*one);
            used += length;
        }
    }
    lines.push(line);
    if !style.code {
        for line in &mut lines {
            let end = line.iter().rposition(|one| !is_space(one)).map_or(0, |last| last + 1);
            line.truncate(end);
            let start = line.iter().take_while(|one| is_space(one)).count();
            line.drain(..start);
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(text: &str) -> Option<String> {
        draw(&doc_markdown::parse(text).unwrap().doc, false)
    }

    #[test]
    fn the_start_of_a_document_is_on_its_picture() {
        let svg =
            drawn("# Plan & more\n\nWhy **now**.\n\n1. First\n\n| a | b |\n| - | - |\n| 1 | 2 |\n")
                .unwrap();
        for words in [">Plan &amp; more<", ">now</tspan>.", ">1.<", ">First<", ">a<", ">2<"] {
            assert!(svg.contains(words), "{words} in {svg}");
        }
    }

    #[test]
    fn lists_of_tasks_formulas_and_pictures_say_what_they_are() {
        let svg = drawn(
            "- [x] Done\n- Plain\n- [ ] Open\n\nMath $a+b$ here.\n\n![](img/long-name.png)\n",
        )
        .unwrap();
        for words in ["l2.5 3l5 -6", "a+b", ">Picture<"] {
            assert!(svg.contains(words), "{words} in {svg}");
        }
        assert_eq!(svg.matches(r#"width="14""#).count(), 2);
        assert_eq!(svg.matches('•').count(), 1);
    }

    #[test]
    fn a_document_without_words_has_no_picture() {
        assert_eq!(drawn(""), None);
    }

    #[test]
    fn a_long_document_stops_at_the_end_of_the_picture() {
        let svg = drawn(&"Many words that go on. ".repeat(5000)).unwrap();
        assert!(svg.matches("<text").count() < 20);
        assert_eq!(wrapped(&plain(&"a".repeat(100)), 200.0, BODY).len(), 6);
    }
}
