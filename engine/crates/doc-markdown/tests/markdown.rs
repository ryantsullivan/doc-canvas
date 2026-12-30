//! What must hold whatever the TypeScript version does. `pnpm engine:parity` compares the two where the page
//! reads and writes Markdown as well.

use doc_markdown::{Node, Preserver, Suggestions, parse, serialize};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};

const HAND_WRITTEN: &str = "---\ntitle:   Plan\n---\n\nTitle\n=====\n\n* first\n* second\n\n\
    Some _emphasis_ and __strong__ text.\n\n***\n\n    code\n\nLast paragraph.\n";

fn canonical(source: &str) -> String {
    let parsed = parse(source).expect("a file that can be read");
    serialize(&parsed.doc.content, parsed.frontmatter.as_deref(), Suggestions::Original)
}

fn save(base: &str, change: impl Fn(&mut Vec<Node>)) -> String {
    let mut parsed = parse(base).expect("a file that can be read");
    change(&mut parsed.doc.content);
    let frontmatter = parsed.frontmatter.as_deref();
    let content = &parsed.doc.content;
    Preserver::default().write(Some(base), content, frontmatter, Suggestions::Original)
}

fn set_last_text(content: &mut [Node], text: &str) {
    if let Some(last) = content.last_mut() {
        last.content = vec![Node::with_text(text)];
    }
}

fn paragraph(text: &str) -> Node {
    let mut parsed = parse("x\n").expect("a paragraph");
    set_last_text(&mut parsed.doc.content, text);
    parsed.doc.content.remove(0)
}

#[test]
fn a_written_file_reads_and_writes_as_itself() {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../packages/core/test/fixtures");
    let mut count = 0;
    for entry in std::fs::read_dir(fixtures).expect("the fixtures are there") {
        let path = entry.expect("a readable entry").path();
        if path.extension().is_some_and(|extension| extension == "md") {
            let source = std::fs::read_to_string(&path).expect("a readable fixture");
            let once = canonical(&source);
            assert_eq!(canonical(&once), once, "{}", path.display());
            count += 1;
        }
    }
    assert!(count > 0);
}

#[test]
fn an_edit_changes_only_its_own_line() {
    let saved = save(HAND_WRITTEN, |content| set_last_text(content, "Another end."));
    assert_eq!(saved, HAND_WRITTEN.replace("Last paragraph.", "Another end."));
}

#[test]
fn a_file_that_nobody_changed_stays_as_it_is() {
    assert_eq!(save(HAND_WRITTEN, |_| {}), HAND_WRITTEN);
}

#[test]
fn a_definition_above_an_underlined_heading_stays_once() {
    let base = "[a]: https://site.example\nTitle [a]\n===\n\n* one\n\nlast\n";
    let saved = save(base, |content| set_last_text(content, "changed"));
    assert_eq!(saved, base.replace("last", "changed"));
}

#[test]
fn blocks_that_come_and_go_leave_the_others_as_they_were() {
    let saved = save(HAND_WRITTEN, |content| {
        // The paragraph with emphasis.
        content.remove(2);
        content.insert(1, paragraph("A new paragraph."));
    });
    assert_eq!(
        saved,
        HAND_WRITTEN
            .replace("=====\n", "=====\n\nA new paragraph.\n")
            .replace("Some _emphasis_ and __strong__ text.\n\n", "")
    );
}

#[test]
fn a_changed_block_is_written_in_the_canonical_style() {
    let saved = save(HAND_WRITTEN, |content| {
        let item = content[1].content.last_mut().expect("a list with items");
        set_last_text(&mut item.content, "changed");
    });
    assert_eq!(saved, HAND_WRITTEN.replace("* first\n* second", "- first\n- changed"));
}

#[test]
fn a_changed_frontmatter_leaves_the_text_as_it_is() {
    let content = parse(HAND_WRITTEN).expect("a file that can be read").doc.content;
    let write = |frontmatter| {
        let mut preserver = Preserver::default();
        preserver.write(Some(HAND_WRITTEN), &content, frontmatter, Suggestions::Original)
    };
    let changed = HAND_WRITTEN.replace("title:   Plan", "title: Plan v2");
    assert_eq!(write(Some("title: Plan v2")), changed);
    // Without one, a rule in the first line must not open another.
    let base = "---\ntitle: x\n---\n\n***\n\nBody.\n\n***\n";
    let content = parse(base).expect("a file that can be read").doc.content;
    let saved = Preserver::default().write(Some(base), &content, None, Suggestions::Original);
    assert_eq!(parse(&saved).expect("a file that can be read").frontmatter, None);
    assert_eq!(canonical(&saved), serialize(&content, None, Suggestions::Original));
}

#[test]
fn the_end_of_the_file_stays_as_it_is() {
    for end in ["No line end", "```js\nlet a;\n\n", "$$ _\n\n", "Two empty lines\n\n\n"] {
        let file = format!("* a\n* b\n\n{end}");
        assert_eq!(save(&file, |_| {}), file);
    }
}

#[test]
fn what_is_kept_means_what_the_canonical_text_means() {
    let samples = [
        HAND_WRITTEN,
        "1) one\n2) two\n\n\n\nText with trailing spaces   \nand a break.\n",
        "> quote\ncontinued\n\n- [ ] task\n- [x] done\n",
        "| a | b |\n|---|:-:|\n| 1 | 2 |\n",
        "<details><summary>More</summary>\n\nHidden _text_.\n\n</details>\n\nAfter.\n",
        "Para one.\n\n\n\nPara two.\n",
        "See [foo] here.\n\nMiddle.\n\nEnd.\n",
        "No final newline",
    ];
    for base in samples {
        let parsed = parse(base).expect("a file that can be read");
        let blocks = parsed.doc.content;
        let mut changes: Vec<Vec<Node>> = (0..blocks.len())
            .map(|at| [&blocks[..at], &blocks[at + 1..]].concat())
            .filter(|left| !left.is_empty())
            .collect();
        let definition = parse("[foo]: https://site.example\n").expect("a definition").doc.content;
        changes.push([&blocks[..], &[paragraph("Added.")]].concat());
        changes.push([&blocks[..], &definition].concat());
        for content in changes {
            let frontmatter = parsed.frontmatter.as_deref();
            let original = Suggestions::Original;
            let saved = Preserver::default().write(Some(base), &content, frontmatter, original);
            assert_eq!(canonical(&saved), serialize(&content, frontmatter, original), "{base}");
        }
    }
}

#[test]
fn a_change_in_a_very_long_file_is_written_quickly() {
    let lines: Vec<String> = (0..5000).map(|line| format!("Line {line} with _em_.\n")).collect();
    let base = lines.join("\n");
    let start = Instant::now();
    let saved = save(&base, |content| content[2500] = paragraph("Changed."));
    assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
    assert_eq!(saved, base.replace("Line 2500 with _em_.", "Changed."));
}

#[test]
fn a_suggestion_is_in_the_file_only_when_accepted() {
    let run = |text: &str, mark: Option<&str>| {
        let marks = mark.map(|kind| json!({ "type": kind }));
        json!({ "type": "text", "text": text, "marks": marks.into_iter().collect::<Vec<_>>() })
    };
    let paragraph: Node = serde_json::from_value(json!({
        "type": "paragraph",
        "content": [
            run("The ", None),
            run("old", Some("suggestionDelete")),
            run("new", Some("suggestionInsert")),
            run(" plan", None),
        ],
    }))
    .expect("a node");
    let write = |suggestions| serialize(std::slice::from_ref(&paragraph), None, suggestions);
    assert_eq!(write(Suggestions::Original), "The old plan\n");
    assert_eq!(write(Suggestions::Accepted), "The new plan\n");
}

/// Text that could take a time that grows with the square of its length.
#[test]
fn long_odd_text_is_quick() {
    let many = |text: &str| text.repeat(5000);
    let sources = [
        many("a "),
        many("*a "),
        many("*a* "),
        many("a**b "),
        many("**a *b* _c_** "),
        many("["),
        many("[a]("),
        many("![a](b) "),
        many("`a "),
        many("<a "),
        many("a_"),
        many(":a["),
        many("&amp;"),
        many("\\*"),
        many("a\n"),
        many("- a\n"),
        many("| a | b |\n"),
        many("[^1]: a\n\n"),
        many("\n\n"),
    ];
    for source in sources {
        let start = Instant::now();
        canonical(&source);
        save(&source, |content| set_last_text(content, "changed"));
        let took = start.elapsed();
        assert!(took < Duration::from_secs(5), "{:?} took {took:?}", &source[..12]);
    }
}

/// Reading goes as deep as the file does: it must stop before the program runs out of stack.
#[test]
fn a_file_that_goes_too_deep_is_refused() {
    let around = |open: &str, close: &str| open.repeat(20_000) + "a" + &close.repeat(20_000);
    let directives: String = (3..1000).rev().map(|size| ":".repeat(size) + "a\n").collect();
    let sources = [
        around("> ", ""),
        around("- ", ""),
        around("[^a]: ", ""),
        around("*a ", " a*"),
        around("**a ", " a**"),
        around("![", "](b)"),
        around("<details><summary>a</summary>", "</details>"),
        around("<details>\n\n", "\n\n</details>"),
        directives,
    ];
    for source in sources {
        let start = Instant::now();
        assert!(parse(&source).is_err(), "{:?}", &source[..12]);
        let took = start.elapsed();
        assert!(took < Duration::from_secs(5), "{:?} took {took:?}", &source[..12]);
    }
    assert!(parse(&("> ".repeat(50) + "a")).is_ok());
}

#[test]
fn a_marker_that_is_left_over_opens_nothing_around_it() {
    // What is left of `*****` after `**` was taken goes with the `*` before it, but only inside `_`.
    let marks = |source: &str, text: &str| {
        let doc = parse(source).expect("a file that can be read").doc;
        let texts = doc.content[0].content.iter();
        let found = texts.into_iter().find(|node| node.text.as_deref() == Some(text));
        found.map(|node| node.marks.iter().map(|mark| mark.kind.clone()).collect::<Vec<_>>())
    };
    assert_eq!(marks("_*>*****&**_", ">"), Some(vec!["italic".into(), "italic".into()]));
    assert_eq!(marks("~**—****:* t~", "**—***"), Some(vec!["strike".into()]));
}

#[test]
fn a_tab_is_a_part_of_an_attribute_name() {
    let doc = parse(":::chart{type\t=e}\n```csv\na,b\n```\n:::").expect("a file").doc;
    assert_eq!(doc.content[0].kind, "rawBlock");
}
