//! Chooses the markers around emphasis, strong and strikethrough, and escapes what is next to them
//! where they would not work. It follows `container-phrasing.js` of `mdast-util-to-markdown`.

use super::safe::{Class, classify, encode_reference};

/// A written part of a text.
#[derive(Clone, Debug)]
pub enum Part {
    Text(String),
    /// What is between two markers, and the markers it can have, the preferred ones first.
    Marked(Marked),
}

#[derive(Clone, Debug)]
pub struct Marked {
    id: usize,
    pub inside: Vec<Part>,
    pub markers: &'static [&'static str],
}

impl Marked {
    pub fn new(inside: Vec<Part>, markers: &'static [&'static str]) -> Self {
        Self { id: 0, inside, markers }
    }

    fn marker(&self, chosen: &[usize]) -> &'static str {
        self.markers[chosen[self.id]]
    }
}

/// A piece of the output; `marked` when it is one of the markers around that.
struct Token {
    value: String,
    marked: Option<usize>,
}

/// Markers next to each other.
struct Run {
    tokens: Vec<usize>,
    /// The token of each marker.
    markers: Vec<usize>,
    start: usize,
    end: usize,
    opens: bool,
    closes: bool,
    /// Markers of `*` and `_` can be split up; the others only match as a whole.
    splits: bool,
}

/// Markers that do not do what they should.
struct Mistake {
    /// What to try other markers for.
    marked: Vec<usize>,
    token: usize,
}

/// The markers to choose from, by what they are around.
type Markers = Vec<&'static [&'static str]>;

/// The text of parts between `before` and `after`.
pub fn join(mut parts: Vec<Part>, before: &str, after: &str) -> String {
    let mut markers = Markers::new();
    number(&mut parts, &mut markers);
    let first = vec![0; markers.len()];
    let mut guessed = first.clone();
    guess(&parts, &mut guessed, before, after);
    let mut tokens = None;
    if guessed != first {
        tokens = fix(&parts, &markers, guessed, before, after);
    }
    let tokens = tokens
        .or_else(|| fix(&parts, &markers, first.clone(), before, after))
        .unwrap_or_else(|| render(&parts, &first, before, after));
    tokens.into_iter().map(|token| token.value).collect()
}

fn number(parts: &mut [Part], markers: &mut Markers) {
    for part in parts {
        if let Part::Marked(marked) = part {
            marked.id = markers.len();
            markers.push(marked.markers);
            number(&mut marked.inside, markers);
        }
    }
}

/// Take other markers than those right outside or next to them.
fn guess(parts: &[Part], chosen: &mut [usize], before: &str, after: &str) {
    let mut previous = before;
    for (index, part) in parts.iter().enumerate() {
        let Part::Marked(marked) = part else {
            previous = "";
            continue;
        };
        let next = if index + 1 == parts.len() { after } else { "" };
        let first = |value: &str| value.chars().next();
        let fits = |value: &&str| {
            let marker = first(value);
            (marker != first(previous) && marker != first(next))
                || (parts.len() == 1
                    && matches!(marker, Some('*' | '_'))
                    && value.len() > before.encode_utf16().count())
        };
        chosen[marked.id] = marked.markers.iter().position(fits).unwrap_or(0);
        let marker = marked.marker(chosen);
        guess(&marked.inside, chosen, marker, marker);
        previous = marker;
    }
}

/// Try other markers until all do what they should.
fn fix(
    parts: &[Part],
    markers: &Markers,
    mut chosen: Vec<usize>,
    before: &str,
    after: &str,
) -> Option<Vec<Token>> {
    let mut tokens = render(parts, &chosen, before, after);
    let mut mistake = check(&tokens, before, after);
    while let Some(found) = mistake {
        (chosen, tokens, mistake) = improve(parts, markers, &chosen, &found, before, after)?;
    }
    Some(tokens)
}

type Improvement = (Vec<usize>, Vec<Token>, Option<Mistake>);

fn improve(
    parts: &[Part],
    markers: &Markers,
    chosen: &[usize],
    mistake: &Mistake,
    before: &str,
    after: &str,
) -> Option<Improvement> {
    for marked in &mistake.marked {
        for other in 0..markers[*marked].len() {
            if other == chosen[*marked] {
                continue;
            }
            let mut trial = chosen.to_vec();
            trial[*marked] = other;
            let tokens = render(parts, &trial, before, after);
            let next = check(&tokens, before, after);
            if next.as_ref().is_none_or(|next| next.token > mistake.token) {
                return Some((trial, tokens, next));
            }
        }
    }
    None
}

fn render(parts: &[Part], chosen: &[usize], before: &str, after: &str) -> Vec<Token> {
    let mut tokens: Vec<Token> = Vec::new();
    let mut encode_after = None;
    let mut previous = before.chars().next_back();
    for (index, part) in parts.iter().enumerate() {
        let marked = match part {
            Part::Text(value) => {
                let mut token = Token { value: value.clone(), marked: None };
                if encode_after.is_some() && encode_after == value.chars().next() {
                    encode_first(std::slice::from_mut(&mut token));
                }
                encode_after = None;
                previous = token.value.chars().next_back().or(previous);
                tokens.push(token);
                continue;
            }
            Part::Marked(marked) => marked,
        };
        let marker = marked.marker(chosen);
        let mut inside = render(&marked.inside, chosen, marker, marker);
        let is_break = |token: &Token| token.value == "\\\n";
        let end = inside.iter().rposition(|token| !is_break(token)).map_or(0, |at| at + 1);
        let breaks = inside.split_off(end);
        let has_breaks = !breaks.is_empty();
        if inside.is_empty() {
            tokens.extend(breaks);
            previous = Some('\n');
            continue;
        }
        let outside_before = previous;
        let outside_after = if has_breaks {
            Some('\\')
        } else {
            match parts.get(index + 1) {
                None => after.chars().next(),
                Some(Part::Text(value)) => value.chars().next(),
                Some(Part::Marked(next)) => next.marker(chosen).chars().next(),
            }
        };
        let is_underscore = marker.starts_with('_');
        let (inner, outer) =
            to_encode(outside_before, inside[0].value.chars().next(), is_underscore);
        if inner {
            encode_first(&mut inside);
        }
        let last = inside.last().and_then(|token| token.value.chars().next_back());
        let (last_inner, last_outer) = to_encode(outside_after, last, is_underscore);
        if last_inner {
            encode_last(&mut inside);
        }
        if outer && !matches!(outside_before, Some('\n' | '\r')) {
            encode_last(&mut tokens);
        }
        if last_outer {
            encode_after = outside_after;
        }
        let token = || Token { value: marker.into(), marked: Some(marked.id) };
        tokens.push(token());
        tokens.extend(inside);
        tokens.push(token());
        tokens.extend(breaks);
        previous = if has_breaks { Some('\n') } else { marker.chars().next_back() };
    }
    tokens
}

/// Whether the characters inside and outside of a marker must be written as references for it to
/// open or close.
fn to_encode(outside: Option<char>, inside: Option<char>, is_underscore: bool) -> (bool, bool) {
    match (classify(outside), classify(inside)) {
        (Class::Letter, Class::Letter) => (is_underscore, is_underscore),
        (Class::Letter | Class::Space, Class::Space) => (true, true),
        (Class::Letter, Class::Punctuation) => (false, true),
        (Class::Punctuation, Class::Space) => (true, false),
        _ => (false, false),
    }
}

fn encode_first(tokens: &mut [Token]) {
    if let Some(Token { value, marked: None }) = tokens.first_mut()
        && let Some(char) = value.chars().next()
    {
        value.replace_range(..char.len_utf8(), &encode_reference(char));
    }
}

fn encode_last(tokens: &mut [Token]) {
    if let Some(Token { value, marked: None }) = tokens.last_mut()
        && let Some(char) = value.pop()
    {
        let escapes = value.chars().rev().take_while(|char| *char == '\\').count();
        if escapes % 2 == 1 {
            // It escaped the character.
            value.push('\\');
        }
        value.push_str(&encode_reference(char));
    }
}

/// Find the first marker that does not do what it should.
fn check(tokens: &[Token], before: &str, after: &str) -> Option<Mistake> {
    let mut runs: Vec<Run> = Vec::new();
    // For each marker that is not right so far, the tokens that have to do with it.
    let mut wrong: Vec<Option<Vec<usize>>> = tokens.iter().map(|_| None).collect();
    let mut run_of: Vec<Option<usize>> = vec![None; tokens.len()];
    let first = |index: usize| tokens[index].value.chars().next();
    let mut index = 0;
    while index < tokens.len() {
        if tokens[index].marked.is_none() {
            index += 1;
            continue;
        }
        let marker = first(index);
        let mut end = index + 1;
        while end < tokens.len() && tokens[end].marked.is_some() && first(end) == marker {
            end += 1;
        }
        let head = if index > 0 { &tokens[index - 1].value } else { before };
        let previous = classify(head.chars().next_back());
        let next = classify(if end < tokens.len() { first(end) } else { after.chars().next() });
        let opens =
            next == Class::Letter || (next == Class::Punctuation && previous != Class::Letter);
        let closes =
            previous == Class::Letter || (previous == Class::Punctuation && next != Class::Letter);
        let strict = marker == Some('_');
        let run: Vec<usize> = (index..end).collect();
        let mut markers = Vec::new();
        for token in &run {
            wrong[*token] = Some(run.clone());
            run_of[*token] = Some(runs.len());
            markers.extend(std::iter::repeat_n(*token, tokens[*token].value.len()));
        }
        runs.push(Run {
            tokens: run,
            start: 0,
            end: markers.len(),
            markers,
            opens: opens && (!strict || previous != Class::Letter || !closes),
            closes: closes && (!strict || next != Class::Letter || !opens),
            splits: matches!(marker, Some('*' | '_')),
        });
        index = end;
    }

    pair(tokens, &mut runs, &mut wrong);

    let (token, involved) =
        wrong.iter().enumerate().find_map(|(token, involved)| Some((token, involved.as_ref()?)))?;
    // What the markers near them are around, the last first.
    let is_involved = |marked: usize| involved.iter().any(|t| tokens[*t].marked == Some(marked));
    let mut related: Vec<usize> = Vec::new();
    for (token, run) in tokens.iter().zip(&run_of) {
        if let (Some(marked), Some(run)) = (token.marked, run)
            && is_involved(marked)
        {
            related.extend(runs[*run].tokens.iter().filter_map(|token| tokens[*token].marked));
        }
    }
    let mut marked: Vec<usize> = Vec::new();
    for token in tokens {
        if let Some(id) = token.marked
            && related.contains(&id)
            && !marked.contains(&id)
        {
            marked.push(id);
        }
    }
    marked.reverse();
    Some(Mistake { marked, token })
}

/// Match markers the way they are when they are read back.
fn pair(tokens: &[Token], runs: &mut [Run], wrong: &mut [Option<Vec<usize>>]) {
    let marker = |run: &Run| tokens[run.tokens[0]].value.chars().next();
    let mut openers: Vec<usize> = Vec::new();
    for closer in 0..runs.len() {
        let kind = marker(&runs[closer]);
        let mut open = if runs[closer].closes { openers.len() } else { 0 };
        while open > 0 && runs[closer].start < runs[closer].end {
            open -= 1;
            let opener = openers[open];
            if marker(&runs[opener]) != kind {
                continue;
            }
            let opener_size = runs[opener].end - runs[opener].start;
            let closer_size = runs[closer].end - runs[closer].start;
            let splits = runs[closer].splits;
            let skip = if splits {
                (runs[opener].closes || runs[closer].opens)
                    && !closer_size.is_multiple_of(3)
                    && (opener_size + closer_size).is_multiple_of(3)
            } else {
                opener_size != runs[opener].markers.len() || opener_size != closer_size
            };
            if skip {
                continue;
            }
            let size = match splits {
                true if opener_size > 1 && closer_size > 1 => 2,
                true => 1,
                false => closer_size,
            };
            let end = runs[opener].end;
            let start = runs[closer].start;
            let opening = runs[opener].markers[end - size..end].to_vec();
            let closing = runs[closer].markers[start..start + size].to_vec();
            let is_whole = |markers: &[usize]| {
                markers[0] == markers[size - 1] && tokens[markers[0]].value.len() == size
            };
            if is_whole(&opening)
                && is_whole(&closing)
                && tokens[opening[0]].marked == tokens[closing[0]].marked
            {
                wrong[opening[0]] = None;
                wrong[closing[0]] = None;
            } else {
                let mut involved = [opening, closing].concat();
                involved.dedup();
                for token in &involved {
                    if let Some(list) = &mut wrong[*token] {
                        list.extend(&involved);
                    }
                }
            }
            runs[opener].end -= size;
            runs[closer].start += size;
            if runs[opener].start == runs[opener].end {
                openers.remove(open);
            }
            open = openers.len();
        }
        if runs[closer].opens && runs[closer].start < runs[closer].end {
            openers.push(closer);
        }
    }
}
