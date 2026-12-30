//! Words for people and for Claude. Lengths are in UTF-16, as in the page.

use doc_markdown::is_space;
use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

/// How many words a text has.
pub fn count(text: &str) -> usize {
    text.split(is_space).filter(|word| !word.is_empty()).count()
}

/// How many words a person counts in a text, where `it's` and `3.5` are one each and a dash is none.
/// The page counts them the same way (`words.ts` in core).
pub fn words_in(text: &str) -> usize {
    let is_word = |c: char| {
        use GeneralCategoryGroup::{Letter, Number};
        matches!(c.general_category_group(), Letter | Number)
    };
    let mut count = 0;
    let mut chars = text.chars().peekable();
    let mut in_word = false;
    while let Some(c) = chars.next() {
        if is_word(c) {
            count += usize::from(!in_word);
            in_word = true;
        } else {
            let joins = in_word && ['\'', '’', '.', '-'].contains(&c);
            in_word = joins && chars.peek().is_some_and(|next| is_word(*next));
        }
    }
    count
}

/// The text with one space for each run of white space, and none around it.
pub fn squeeze(text: &str) -> String {
    text.split(is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Text cut to a length, with an ellipsis.
pub fn cut(text: &str, max: usize) -> String {
    if doc_model::text::units(text) <= max {
        return text.into();
    }
    format!("{}…", &text[..doc_model::text::byte(text, max - 1)])
}

/// Text on one line, cut to a length.
pub fn clip(text: &str, max: usize) -> String {
    cut(&squeeze(text), max)
}

/// `1 open comment`, `2 open comments`.
pub fn plural(count: usize, noun: &str) -> String {
    format!("{count} {noun}{}", if count == 1 { "" } else { "s" })
}

/// Text with a space before it, or nothing when it is empty.
pub fn spaced(text: &str) -> String {
    if text.is_empty() { String::new() } else { format!(" {text}") }
}

/// The value of a field of frontmatter, without quotes.
pub fn field(frontmatter: &str, name: &str) -> Option<String> {
    let blank = [' ', '\t'];
    let mut lines = frontmatter.lines().peekable();
    let value = std::iter::from_fn(|| Some((lines.next()?, lines.peek().copied()))).find_map(
        |(line, next)| {
            let value = line.strip_prefix(name)?.strip_prefix(':')?.trim_matches(blank);
            let goes_on =
                next.is_some_and(|next| next.starts_with(blank) && !next.trim().is_empty());
            let words =
                !value.is_empty() && !value.starts_with(['|', '>', '&', '*', '!', '{', '[']);
            (words && !goes_on).then_some(value)
        },
    )?;
    let inside = |quote| value.strip_prefix(quote)?.strip_suffix(quote);
    if let Some(words) = inside('\'') {
        return Some(words.replace("''", "'"));
    }
    let Some(words) = inside('"') else { return Some(value.into()) };
    Some(serde_json::from_str(value).unwrap_or_else(|_| words.into()))
}

#[cfg(test)]
mod tests {
    use super::{field, words_in};

    #[test]
    fn words_are_counted_as_the_page_counts_them() {
        for (text, count) in [
            ("", 0),
            ("It's 3.5 well-known — words.", 4),
            ("one--two, 'three' four.", 4),
            ("Für 日本語 ²", 3),
        ] {
            assert_eq!(words_in(text), count, "{text}");
        }
    }

    #[test]
    fn a_field_is_read_as_the_page_reads_it() {
        let title = |frontmatter| field(frontmatter, "title");
        assert_eq!(
            title("a: 1\ntitle: Plan for spring  \nb: 2").as_deref(),
            Some("Plan for spring")
        );
        assert_eq!(
            title(r#"title: "A \"big\" plan: two""#).as_deref(),
            Some(r#"A "big" plan: two"#)
        );
        assert_eq!(title("title: 'It''s on'").as_deref(), Some("It's on"));
        for none in [
            "title:\nowner: Sam",
            "title: >\n  A long title",
            "title: Plan\n  goes on",
            "title: [a]",
        ] {
            assert_eq!(title(none), None);
        }
    }
}
