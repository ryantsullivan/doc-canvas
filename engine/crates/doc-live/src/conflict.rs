//! The markers that git leaves in a file when a merge fails.

/// A file with conflicts is made of these; together they are the whole file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Part<'a> {
    Text(&'a str),
    Conflict(Hunk),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Hunk {
    pub ours: String,
    pub theirs: String,
    /// What both sides started from, when the file has it.
    pub base: Option<String>,
    /// What is after the markers, such as `HEAD`.
    pub ours_label: String,
    pub theirs_label: String,
}

/// Which side of a conflict to keep.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    Ours,
    Theirs,
    /// Ours, and then theirs.
    Both,
}

/// The line without its end.
fn bare(line: &str) -> &str {
    line.strip_suffix('\n').map_or(line, |line| line.strip_suffix('\r').unwrap_or(line))
}

/// The marker of a line: seven of the same character, and then a space or nothing.
fn marker(line: &str) -> Option<char> {
    let line = bare(line);
    let first = line.chars().next().filter(|char| matches!(char, '<' | '|' | '=' | '>'))?;
    let rest = line.trim_start_matches(first);
    let is_marker = line.len() - rest.len() == 7
        && (rest.is_empty() || (first != '=' && rest.starts_with(' ')));
    is_marker.then_some(first)
}

/// An open code fence: its character, and how many of them.
type Fence = Option<(char, usize)>;

fn after_line(line: &str, fence: Fence) -> Fence {
    let line = bare(line);
    let text = line.trim_start_matches(' ');
    let is_indented = line.len() - text.len() > 3;
    let Some(first) = text.chars().next().filter(|char| matches!(char, '`' | '~') && !is_indented)
    else {
        return fence;
    };
    let rest = text.trim_start_matches(first);
    let size = text.len() - rest.len();
    match fence {
        None if size >= 3 => Some((first, size)),
        Some((open, least)) if first == open && size >= least => {
            (!rest.trim_matches([' ', '\t']).is_empty()).then_some((open, least))
        }
        _ => fence,
    }
}

/// Split a file at its conflicts. Markers in code, and those that do not end, are text.
pub fn parse_conflicts(text: &str) -> Vec<Part<'_>> {
    let mut parts = Vec::new();
    let mut fence = None;
    // Where the text that is not in a part yet starts, and where the next line does.
    let (mut start, mut at) = (0, 0);
    while let Some(line) = text[at..].split_inclusive('\n').next() {
        if fence.is_none()
            && marker(line) == Some('<')
            && let Some((hunk, size)) = read_hunk(&text[at..])
        {
            if start < at {
                parts.push(Part::Text(&text[start..at]));
            }
            // What follows is read as it is with our side.
            fence = hunk.ours.lines().fold(fence, |fence, line| after_line(line, fence));
            parts.push(Part::Conflict(hunk));
            at += size;
            start = at;
            continue;
        }
        fence = after_line(line, fence);
        at += line.len();
    }
    if start < at {
        parts.push(Part::Text(&text[start..at]));
    }
    parts
}

/// The conflict that text starts with, and its size with its markers.
fn read_hunk(text: &str) -> Option<(Hunk, usize)> {
    let label = |line: &str| bare(line).get(8..).unwrap_or("").trim().to_owned();
    let mut lines = text.split_inclusive('\n');
    let first = lines.next()?;
    let mut size = first.len();
    let mut hunk = Hunk { ours_label: label(first), ..Hunk::default() };
    let mut has_theirs = false;
    for line in lines {
        size += line.len();
        match marker(line) {
            Some('|') if !has_theirs && hunk.base.is_none() => hunk.base = Some(String::new()),
            Some('=') if !has_theirs => has_theirs = true,
            Some('>') if has_theirs => {
                hunk.theirs_label = label(line);
                return Some((hunk, size));
            }
            // Another conflict starts before this one ends.
            Some('<') => return None,
            _ if has_theirs => hunk.theirs.push_str(line),
            _ => hunk.base.as_mut().unwrap_or(&mut hunk.ours).push_str(line),
        }
    }
    None
}

/// The file with our side of each conflict, for a glance at it.
pub fn with_ours(text: &str) -> String {
    let ours = parse_conflicts(text).into_iter().map(|part| match part {
        Part::Text(text) => text.into(),
        Part::Conflict(hunk) => hunk.ours,
    });
    ours.collect()
}

/// The file with one side of each conflict; there has to be a choice for each.
pub fn resolve_conflicts(text: &str, choices: &[Choice]) -> crate::Result<String> {
    let parts = parse_conflicts(text);
    let count = parts.iter().filter(|part| matches!(part, Part::Conflict(_))).count();
    if count != choices.len() {
        let given = choices.len();
        let message = format!("The file has {count} conflicts; {given} choices were given.");
        return crate::Error::call(message);
    }
    let mut choices = choices.iter();
    let texts = parts.into_iter().map(|part| match part {
        Part::Text(text) => text.into(),
        Part::Conflict(hunk) => match choices.next() {
            Some(Choice::Theirs) => hunk.theirs,
            Some(Choice::Both) => both(&hunk.ours, &hunk.theirs),
            _ => hunk.ours,
        },
    });
    Ok(texts.collect())
}

/// Both sides, with an empty line between them, so that two paragraphs stay two.
fn both(ours: &str, theirs: &str) -> String {
    if ours.trim().is_empty() || theirs.trim().is_empty() {
        return format!("{ours}{theirs}");
    }
    let line = if ours.contains("\r\n") || theirs.contains("\r\n") { "\r\n" } else { "\n" };
    let end = if ours.ends_with('\n') { "" } else { line };
    let is_empty = |line: Option<&str>| {
        line.is_some_and(|line| {
            line.ends_with('\n') && bare(line).trim_matches([' ', '\t']).is_empty()
        })
    };
    let ours = format!("{ours}{end}");
    let has_gap = is_empty(ours.split_inclusive('\n').next_back())
        || is_empty(theirs.split_inclusive('\n').next());
    format!("{ours}{}{theirs}", if has_gap { "" } else { line })
}
