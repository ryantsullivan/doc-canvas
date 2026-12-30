//! What the page of every file in the project asks of documents.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use canvas_engine::embed::{EmbedRef, EmbedView};
use canvas_engine::{
    About, Can, Engine, Files, Passage, ToolError, Use, Waiting, async_trait, doc_key, place_for,
};
use doc_live::{
    AuthorKind, CommentStatus, Range, Thread, blocks_from_markdown, has_conflicts,
    inline_from_markdown, origin, replace_inline,
};
use doc_markdown::Suggestions;
use serde_json::{Value, json};

use crate::diagrams::{FOLDER, folder_in};
use crate::docs::{heading_text, title};
use crate::headings;
use crate::home::plain_text;
use crate::words::{field, words_in};
use crate::workspace::{entries, json_files, read, read_document};
use crate::{Canvas, KIND};

/// The words of a document, counted as its page counts them, without its frontmatter: `1,240 words`.
fn size(text: &str) -> String {
    let count = doc_markdown::parse(text).map_or(0, |parsed| words_in(&plain_text(&parsed.doc)));
    let (thousands, rest) = (count / 1000, count % 1000);
    let count_text =
        if thousands > 0 { format!("{thousands},{rest:03}") } else { rest.to_string() };
    format!("{count_text} {}", if count == 1 { "word" } else { "words" })
}

/// Whether a title means itself in YAML without quotes, so that undoing a rename leaves the line as it was.
fn is_plain(title: &str) -> bool {
    let words = title.to_lowercase();
    title.starts_with(char::is_alphabetic)
        && title.ends_with(char::is_alphanumeric)
        && title.chars().all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | ',' | '.'))
        && !["true", "false", "null", "yes", "no", "on", "off", "y", "n"].contains(&words.as_str())
}

/// Frontmatter with another title, or `None` when it has none on a line of its own.
fn retitled(frontmatter: &str, title: &str) -> Option<String> {
    field(frontmatter, "title")?;
    let mut done = false;
    let lines = frontmatter.split('\n').map(|line| {
        if !done && line.starts_with("title:") {
            done = true;
            // A JSON text is one in YAML too.
            let text = if is_plain(title) { title.to_string() } else { json!(title).to_string() };
            return format!("title: {text}");
        }
        line.to_string()
    });
    Some(lines.collect::<Vec<_>>().join("\n"))
}

/// The diagrams of a document, for a copy of it. A link is left out.
fn copy_diagrams(from: &Path, to: &Path) -> io::Result<()> {
    for (name, entry) in entries(from) {
        if entry.file_type()?.is_file() {
            std::fs::create_dir_all(to)?;
            std::fs::copy(entry.path(), to.join(name))?;
        }
    }
    Ok(())
}

impl Canvas {
    /// What Claude left for the person: suggestions, and open threads in which it had the last word.
    fn waiting(&self, path: &str) -> Waiting {
        let answered = |thread: &&Thread| {
            let last = thread.comments.iter().rev().find(|c| !c.body.trim().is_empty());
            thread.status == CommentStatus::Open
                && last.is_some_and(|last| last.author.kind == AuthorKind::Claude)
        };
        let files = json_files(&self.docs.workspace.side_folder(path).join("suggestions"));
        let suggested = files.iter().filter(|file| {
            let read = read(file).ok().flatten().and_then(|text| serde_json::from_str(&text).ok());
            read.is_some_and(|read: Value| read["author"]["kind"] == "claude")
        });
        Waiting {
            suggestions: suggested.count() as u32,
            answers: self.docs.threads(path).iter().filter(answered).count() as u32,
        }
    }

    fn name_for(&self, engine: &Engine, folder: &str, title: &str) -> String {
        place_for(engine, KIND, folder, title, "document", ".md")
    }

    async fn retitle(&self, engine: &Arc<Engine>, path: &str, title: &str) -> anyhow::Result<()> {
        self.docs.workspace.resolve_real(path)?;
        engine.docs.open(&doc_key(KIND, path)).await?;
        let live = self.docs.get(path);
        let live = live.ok_or_else(|| anyhow::anyhow!("the document did not open"))?;
        anyhow::ensure!(!live.has_conflict(), "it has both sides of a git merge in it");
        if let Some(new) = live.frontmatter().and_then(|text| retitled(&text, title)) {
            live.set_meta("frontmatter", &json!(new), origin::PERSON);
            return Ok(());
        }
        let words = heading_text(title);
        live.edit(origin::PERSON, |tr| {
            let mut at = 0;
            for block in tr.doc.children() {
                if block.name() == "heading" && block.attrs().get("level") == Some(&json!(1)) {
                    let inside = Range { from: at + 1, to: at + block.size() - 1 };
                    return replace_inline(tr, inside, &inline_from_markdown(&words)?, None)
                        .map(drop);
                }
                at += block.size();
            }
            Ok(tr.insert(0, blocks_from_markdown(&format!("# {words}"), None)?)?)
        })?;
        Ok(())
    }

    /// Write a copy with the diagrams, but not with what was said about it.
    fn copy_files(&self, from: &str, to: &str) -> anyhow::Result<()> {
        let workspace = &self.docs.workspace;
        let text = match self.docs.get(from) {
            Some(live) => live.markdown(Suggestions::Original)?,
            None => read_document(&workspace.resolve_real(from)?)?.unwrap_or_default(),
        };
        anyhow::ensure!(!has_conflicts(&text), "it has both sides of a git merge in it");
        let text = text.replace(&folder_in(workspace, from), &folder_in(workspace, to));
        let folder = |path| workspace.side_folder(path).join(FOLDER);
        let diagrams = folder(from);
        if diagrams.exists() {
            workspace.resolve_real(&workspace.name(&diagrams))?;
            copy_diagrams(&diagrams, &folder(to))?;
        }
        anyhow::ensure!(self.docs.create(to, &text)?, "there is a document at {to} already");
        Ok(())
    }
}

#[async_trait]
impl Files for Canvas {
    fn can(&self) -> Can {
        Can { show: true, hold: true, ..Can::ALL }
    }

    fn about(&self, _engine: &Engine, path: &str) -> Option<About> {
        let file = self.docs.workspace.resolve_real(path).ok()?;
        let text = match read_document(&file) {
            Ok(text) => text?,
            Err(why) if why.kind() == io::ErrorKind::InvalidData => {
                return Some(About {
                    problem: Some(
                        "Its letters are saved in an older way. Ask the AI to save it again."
                            .into(),
                    ),
                    ask: Some(format!(
                        "Please save `{path}` as UTF-8, with the same letters in it."
                    )),
                    ..About::default()
                });
            }
            Err(_) => return None,
        };
        let has_words = text.chars().any(char::is_alphanumeric);
        Some(About {
            title: title(&text, path),
            size: Some(size(&text)),
            cover: has_words,
            waiting: self.waiting(path),
            dark_cover: has_words,
            ..About::default()
        })
    }

    fn passages(&self, _engine: &Engine, path: &str) -> Option<Vec<Passage>> {
        let file = self.docs.workspace.resolve_real(path).ok();
        // A document that cannot be read says so on its card, and has nothing to find.
        let text = file.and_then(|file| read(&file).ok()).flatten().unwrap_or_default();
        let parsed = doc_markdown::parse(&text);
        Some(parsed.map(|parsed| headings::passages(&parsed.doc)).unwrap_or_default())
    }

    fn uses(&self, _engine: &Engine, path: &str) -> Option<Vec<Use>> {
        self.used_by(path)
    }

    async fn place(
        &self,
        engine: &Arc<Engine>,
        path: &str,
        block: &EmbedRef,
        drawn: &EmbedView,
    ) -> Result<String, ToolError> {
        self.place_part(engine, path, block, drawn).await
    }

    async fn cover(
        &self,
        engine: &Arc<Engine>,
        path: &str,
        dark: bool,
    ) -> Result<Option<Vec<u8>>, ToolError> {
        let failed = |why: String| ToolError::new(why);
        let file = self.docs.workspace.resolve_real(path).map_err(|e| failed(e.to_string()))?;
        let fonts = engine.fonts.clone();
        let draw = move || -> anyhow::Result<Option<Vec<u8>>> {
            let Some(text) = read_document(&file)? else { return Ok(None) };
            let parsed = doc_markdown::parse(&text).map_err(|_| anyhow::anyhow!("too deep"))?;
            let svg = crate::cover::draw(&parsed.doc, dark);
            svg.map(|svg| canvas_engine::render::svg_to_png(&svg, &fonts, 1.0)).transpose()
        };
        let drawn = tokio::task::spawn_blocking(draw).await.map_err(|e| failed(e.to_string()))?;
        drawn.map_err(|e| failed(format!("{e:#}")))
    }

    async fn begin(&self, engine: &Arc<Engine>, title: &str) -> Result<String, ToolError> {
        let failed = |why: String| ToolError::new(format!("Nothing was made: {why}."));
        let path = self.name_for(engine, "", title);
        let text = self.docs.template_text(None, &path, Some(title)).unwrap_or_default();
        match self.docs.create(&path, &text) {
            Ok(true) => Ok(path),
            Ok(false) => Err(failed(format!("there is a document at {path} already"))),
            Err(why) => Err(failed(why.to_string())),
        }
    }

    async fn rename(&self, engine: &Arc<Engine>, path: &str, title: &str) -> Result<(), ToolError> {
        self.retitle(engine, path, title)
            .await
            .map_err(|why| ToolError::new(format!("It was not renamed: {why:#}.")))?;
        engine.docs.flush(&doc_key(KIND, path)).await.map_err(|why| {
            ToolError::new(format!("The title is new, but it is not saved yet: {why:#}."))
        })
    }

    async fn copy(
        &self,
        engine: &Arc<Engine>,
        path: &str,
        title: &str,
    ) -> Result<String, ToolError> {
        let failed = |why: anyhow::Error| ToolError::new(format!("It was not copied: {why:#}."));
        let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
        let to = self.name_for(engine, folder, title);
        tokio::task::block_in_place(|| self.copy_files(path, &to)).map_err(failed)?;
        self.rename(engine, &to, title).await?;
        Ok(to)
    }

    /// The file, and the folder with all that belongs to it: comments, suggestions, diagrams.
    fn parts(&self, _engine: &Engine, path: &str) -> Option<Vec<PathBuf>> {
        let workspace = &self.docs.workspace;
        Some(vec![workspace.root().join(path), workspace.side_folder(path)])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_counted_without_the_frontmatter() {
        assert_eq!(size("---\ntitle: A plan\n---\n# One - two\n"), "2 words");
        assert_eq!(size("One"), "1 word");
        assert_eq!(size("One\n\n:::chart{type=bar}\n```csv\na,b\n1,2\n```\n:::\n"), "1 word");
        assert_eq!(size(&"word ".repeat(12_034)), "12,034 words");
    }

    #[test]
    fn a_title_in_the_frontmatter_is_the_one_that_changes() {
        let new = retitled("status: draft\ntitle: 'Old'\ntags: a", "It's \"new\": 1").unwrap();
        assert_eq!(new, "status: draft\ntitle: \"It's \\\"new\\\": 1\"\ntags: a");
        assert_eq!(field(&new, "title").as_deref(), Some("It's \"new\": 1"));
        assert_eq!(retitled("title: Old", "Visits by day").unwrap(), "title: Visits by day");
        assert_eq!(retitled("title: Old", "No").unwrap(), "title: \"No\"");
        assert_eq!(retitled("status: draft", "New"), None);
    }
}
