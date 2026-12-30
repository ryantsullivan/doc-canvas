//! The open documents, as the engine loads and saves them, and what is known of all the others.

use crate::diagrams::module_at;
use crate::history::{History, Reason};
use crate::link::Posted;
use crate::words::field;
use crate::workspace::{Workspace, entries, json_files, read, read_document};
use canvas_engine::Persist;
use canvas_engine::yrs::Doc;
use doc_live::{CommentStatus, Live, ReviewState, Thread, assemble_threads};
use doc_markdown::{Suggestions, is_space, normalise, parse, serialize, trim};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

pub struct Docs {
    pub workspace: Workspace,
    /// The folders with templates. The first one with a template of a name has it.
    template_folders: Vec<PathBuf>,
    open: Mutex<HashMap<String, Arc<Live>>>,
    pub posted: Arc<Posted>,
    pub history: History,
    /// The modules of diagrams that changed on disk: the document and the file of each.
    changed: UnboundedSender<Changed>,
}

/// The document of a diagram, and the name of its file.
pub type Changed = (String, String);

/// A document in a list.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub path: String,
    pub title: String,
    pub review_state: String,
    pub updated_at: String,
    pub open_threads: usize,
    pub open_suggestions: usize,
}

/// A line that was found.
#[derive(Clone, Debug, Serialize)]
pub struct Hit {
    pub path: String,
    pub title: String,
    pub line: usize,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Backlink {
    pub path: String,
    pub title: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Template {
    pub name: String,
    pub title: String,
    pub description: String,
    /// Its Markdown, with `{{title}}` for the title.
    pub text: String,
}

impl Persist for Docs {
    fn load(&self, key: &str, doc: &Doc) -> anyhow::Result<()> {
        let path = self.workspace.resolve_real(key)?;
        read_document(&path)?;
        // Whoever makes a new document writes its file first. An old address must not make one.
        anyhow::ensure!(path.is_file(), "There is no document at {key}.");
        let live = Live::open(doc, &path, &self.workspace.side_folder(key))?;
        self.keep(key, &live, Reason::Opened);
        let posted = self.posted.clone();
        live.on_request(|origin| origin.starts_with(b"peer:"), move |id| posted.add(id));
        self.open.lock().unwrap().insert(key.into(), Arc::new(live));
        Ok(())
    }

    fn save(&self, key: &str, _doc: &Doc) -> anyhow::Result<Vec<PathBuf>> {
        let live = self.loaded(key)?;
        let written = live.save()?;
        if self.history.is_due(key) {
            self.keep(key, &live, Reason::Autosave);
        }
        Ok(written)
    }

    fn watch_paths(&self, key: &str) -> Vec<PathBuf> {
        let folder = self.workspace.side_folder(key);
        vec![self.workspace.root().join(key), folder.join("comments"), folder.join("diagrams")]
    }

    fn merge_from_disk(&self, key: &str, _doc: &Doc, changed: &[PathBuf]) -> anyhow::Result<()> {
        for file in changed.iter().filter_map(|path| module_at(&self.workspace, key, path)) {
            let _ = self.changed.send((key.into(), file));
        }
        Ok(self.loaded(key)?.merge_from_disk()?)
    }
}

impl Docs {
    /// Also gives where to hear of the modules that change on disk.
    pub fn new(
        workspace: Workspace,
        templates: Option<PathBuf>,
    ) -> (Self, UnboundedReceiver<Changed>) {
        let (sender, changed) = unbounded_channel();
        let own = workspace.root().join(".doc-canvas-templates");
        let template_folders = [Some(own), templates].into_iter().flatten().collect();
        let docs = Self {
            history: History::new(workspace.clone()),
            workspace,
            template_folders,
            open: Mutex::default(),
            posted: Arc::default(),
            changed: sender,
        };
        (docs, changed)
    }

    /// Keep a snapshot of a document. One that cannot be written holds up nothing.
    fn keep(&self, path: &str, live: &Live, reason: Reason) {
        if !live.has_conflict()
            && let Ok(text) = live.markdown(Suggestions::Original)
        {
            let _ = self.history.keep(path, &text, reason, &[]);
        }
    }

    /// An open document, by its path.
    pub fn get(&self, path: &str) -> Option<Arc<Live>> {
        self.open.lock().unwrap().get(path).cloned()
    }

    /// A document whose files are gone is not open any more.
    pub fn forget(&self, path: &str) {
        self.open.lock().unwrap().remove(path);
    }

    /// Make the file of a new document. One that is there already is left as it is.
    /// Gives whether it was new.
    pub fn create(&self, path: &str, text: &str) -> io::Result<bool> {
        let file = self.workspace.root().join(path);
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        match fs::File::create_new(file) {
            Ok(mut file) => file.write_all(text.as_bytes()).map(|()| true),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn loaded(&self, path: &str) -> anyhow::Result<Arc<Live>> {
        self.get(path).ok_or_else(|| anyhow::anyhow!("{path} is not open"))
    }

    /// The open documents, by their paths and in the order of those.
    pub fn open_documents(&self) -> Vec<(String, Arc<Live>)> {
        let open = self.open.lock().unwrap();
        let mut documents: Vec<_> =
            open.iter().map(|(path, live)| (path.clone(), live.clone())).collect();
        documents.sort_by(|(a, _), (b, _)| a.cmp(b));
        documents
    }

    pub fn open_paths(&self) -> Vec<String> {
        self.open_documents().into_iter().map(|(path, _)| path).collect()
    }

    /// The text of a document as it is in the file, or will be after the next save.
    pub fn text(&self, path: &str, suggestions: Suggestions) -> String {
        match self.get(path) {
            Some(live) => live.markdown(suggestions).unwrap_or_default(),
            None => read(&self.workspace.root().join(path)).ok().flatten().unwrap_or_default(),
        }
    }

    /// Every document, the one that changed last first.
    pub fn list(&self) -> Vec<Summary> {
        let documents = self.workspace.documents();
        let mut list: Vec<_> = documents.iter().map(|path| self.summary(path)).collect();
        list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        list
    }

    pub fn summary(&self, path: &str) -> Summary {
        let folder = self.workspace.side_folder(path);
        let threads = self.threads(path);
        let (state, open_suggestions) = match self.get(path) {
            Some(live) => (live.review_state().name().to_owned(), live.suggestion_count()),
            None => {
                let review = read(&folder.join("review.json")).ok().flatten();
                let review: Value =
                    serde_json::from_str(&review.unwrap_or_default()).unwrap_or_default();
                let state = review["state"].as_str().unwrap_or(ReviewState::Draft.name());
                (state.to_owned(), json_files(&folder.join("suggestions")).len())
            }
        };
        Summary {
            path: path.into(),
            title: title(&self.text(path, Suggestions::Original), path),
            review_state: state,
            updated_at: changed(&self.workspace.root().join(path)),
            open_threads: threads.iter().filter(|t| t.status == CommentStatus::Open).count(),
            open_suggestions,
        }
    }

    /// The comment threads of a document, the oldest first: those of its files when it is not open.
    pub fn threads(&self, path: &str) -> Vec<Thread> {
        let threads = match self.get(path) {
            Some(live) => live.threads(),
            None => {
                let files = json_files(&self.workspace.side_folder(path).join("comments"));
                let read = |path: PathBuf| serde_json::from_str(&read(&path).ok()??).ok();
                let files: Vec<Value> = files.into_iter().filter_map(read).collect();
                assemble_threads(&files).into_iter().map(|(_, thread)| thread).collect()
            }
        };
        typed(&threads)
    }

    /// The lines that have all of these words, in any order and any case, or the documents whose path
    /// or title has.
    pub fn search(&self, query: &str, limit: usize, each: usize) -> Vec<Hit> {
        let query = query.to_lowercase();
        let words: Vec<_> = query.split(is_space).filter(|word| !word.is_empty()).collect();
        let mut hits = Vec::new();
        if words.is_empty() {
            return hits;
        }
        for path in self.workspace.documents() {
            let mut text = self.text(&path, Suggestions::Original);
            let title = title(&text, &path);
            let has_all = |texts: &[&str]| {
                let texts: Vec<_> = texts.iter().map(|text| text.to_lowercase()).collect();
                words.iter().all(|word| texts.iter().any(|text| text.contains(word)))
            };
            // Words that are only proposed so far are on the page too, though not in the file.
            if let Some(live) = self.get(&path)
                && !text.split('\n').any(|line| has_all(&[line]))
            {
                text = live.markdown(Suggestions::Accepted).unwrap_or_default();
            }
            let before = hits.len();
            let lines = text.split('\n').enumerate().filter(|(_, line)| has_all(&[line]));
            hits.extend(lines.take(each).map(|(index, line)| Hit {
                path: path.clone(),
                title: title.clone(),
                line: index + 1,
                text: start_of(line),
            }));
            if hits.len() == before && has_all(&[&path, &title]) {
                hits.push(Hit { path, title: title.clone(), line: 1, text: title });
            }
            if hits.len() >= limit {
                hits.truncate(limit);
                break;
            }
        }
        hits
    }

    /// The documents that link to one.
    pub fn backlinks(&self, target: &str) -> Vec<Backlink> {
        let documents = self.workspace.documents().into_iter().filter(|path| path != target);
        let links = documents.filter_map(|path| {
            let text = self.text(&path, Suggestions::Original);
            let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
            let is_to_target = |address: &str| {
                let address = decode(address.split('#').next().unwrap_or_default());
                let full = match address.strip_prefix('/') {
                    Some(full) => full.to_owned(),
                    None => format!("{folder}/{address}"),
                };
                !address.is_empty()
                    && !has_scheme(&address)
                    && self.workspace.relative(&full).is_ok_and(|path| path == target)
            };
            let line = text.split('\n').find(|line| addresses(line).any(&is_to_target))?;
            Some(Backlink { title: title(&text, &path), text: start_of(line), path })
        });
        links.collect()
    }

    /// Those of the team first, and then by their `order`, or else by their names.
    pub fn templates(&self) -> Vec<Template> {
        let mut templates: Vec<Template> = Vec::new();
        for folder in &self.template_folders {
            let mut found = self.templates_in(folder);
            found.retain(|(_, new)| templates.iter().all(|template| template.name != new.name));
            found.sort_by(|(a, _), (b, _)| a.total_cmp(b));
            templates.extend(found.into_iter().map(|(_, template)| template));
        }
        templates
    }

    fn templates_in(&self, folder: &Path) -> Vec<(f64, Template)> {
        let mut templates = Vec::new();
        for (file, entry) in entries(folder) {
            let Some(name) = file.strip_suffix(".md") else { continue };
            // Git can give the files of a plugin other line ends on Windows.
            let text = normalise(&read(&entry.path()).ok().flatten().unwrap_or_default());
            let frontmatter = frontmatter(&text);
            let order = field(&frontmatter, "order").and_then(|order| order.parse().ok());
            let order = order.filter(|order: &f64| order.is_finite()).unwrap_or(f64::INFINITY);
            let template = Template {
                name: name.into(),
                title: field(&frontmatter, "title").unwrap_or_else(|| name.into()),
                description: field(&frontmatter, "description").unwrap_or_default(),
                text: body_of(&text).into(),
            };
            templates.push((order, template));
        }
        templates
    }

    /// The text that a new document starts with, or `None` when there is no such template. The title is
    /// the one that the person typed, or else comes from the name of the file.
    pub fn template_text(
        &self,
        template: Option<&str>,
        path: &str,
        typed: Option<&str>,
    ) -> Option<String> {
        let words = typed.unwrap_or_default().split(is_space).filter(|word| !word.is_empty());
        let typed = words.collect::<Vec<_>>().join(" ");
        let mut title = file_title(path).split(['-', '_']).collect::<Vec<_>>().join(" ");
        if let Some(first) = title.get_mut(..1) {
            first.make_ascii_uppercase();
        }
        let title = heading_text(if typed.is_empty() { &title } else { &typed });
        let Some(template) = template.filter(|name| !name.is_empty() && *name != "blank") else {
            return Some(if typed.is_empty() { typed } else { format!("# {title}\n") });
        };
        let template = self.templates().into_iter().find(|other| other.name == template)?;
        let (mut result, mut rest) = (String::new(), &*template.text);
        while let Some((before, after)) = rest.split_once("{{") {
            result.push_str(before);
            match after.split_once("}}").filter(|(name, _)| trim(name) == "title") {
                Some((_, after)) => {
                    result.push_str(&title);
                    rest = after;
                }
                None => {
                    result.push_str("{{");
                    rest = after;
                }
            }
        }
        Some(result + rest)
    }
}

/// When a file changed last.
pub fn changed(file: &Path) -> String {
    let changed = fs::metadata(file).and_then(|file| file.modified());
    doc_live::time::format(changed.unwrap_or_else(|_| SystemTime::now()))
}

/// Threads as they are here. One that is not made as it should be is left out.
pub fn typed(threads: &[Value]) -> Vec<Thread> {
    threads.iter().filter_map(|thread| Thread::deserialize(thread).ok()).collect()
}

/// A template without its frontmatter, which is about the template.
fn body_of(text: &str) -> &str {
    let body = text.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---\n"));
    body.map_or(text, |(_, body)| body.trim_start_matches('\n'))
}

fn frontmatter(text: &str) -> String {
    parse(text).ok().and_then(|parsed| parsed.frontmatter).unwrap_or_default()
}

/// The title of a document: that of its frontmatter, its first heading, or the name of its file.
pub fn title(text: &str, path: &str) -> String {
    let Ok(parsed) = parse(text) else { return file_title(path).into() };
    if let Some(title) = field(parsed.frontmatter.as_deref().unwrap_or_default(), "title") {
        return title;
    }
    let is_title = |node: &&doc_markdown::Node| {
        let level = node.attrs.as_ref().and_then(|attrs| attrs.get("level"));
        node.kind == "heading" && level.is_some_and(|level| *level == 1)
    };
    let heading = parsed.doc.content.iter().find(is_title).map(words_of).unwrap_or_default();
    if heading.is_empty() { file_title(path).into() } else { heading }
}

pub fn words_of(node: &doc_markdown::Node) -> String {
    node.content.iter().filter_map(|node| node.text.as_deref()).collect()
}

/// Words as the Markdown of a heading, so that `*` or `<b>` in a title stay as they were typed.
pub fn heading_text(words: &str) -> String {
    let heading = doc_markdown::Node::deserialize(json!({
        "type": "heading",
        "attrs": { "level": 1 },
        "content": [{ "type": "text", "text": words }],
    }));
    let Ok(heading) = heading else { return words.into() };
    let text = serialize(&[heading], None, Suggestions::Original);
    trim(trim(&text).trim_start_matches("# ")).into()
}

fn file_title(path: &str) -> &str {
    let name = Path::new(path).file_stem().and_then(|name| name.to_str());
    name.unwrap_or(path)
}

fn start_of(line: &str) -> String {
    let line = trim(line);
    line[..doc_model::text::byte(line, 200)].into()
}

/// The addresses of the links in a line of Markdown.
fn addresses(line: &str) -> impl Iterator<Item = &str> {
    line.split("](").skip(1).map(|rest| rest.split([')', ' ', '\t']).next().unwrap_or_default())
}

fn has_scheme(address: &str) -> bool {
    address.split_once(':').is_some_and(|(scheme, _)| {
        !scheme.is_empty() && scheme.bytes().all(|byte| byte.is_ascii_alphabetic())
    })
}

/// An address without `%20` and the like.
pub fn decode(address: &str) -> String {
    let bytes = address.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let code = address.get(at + 1..at + 3).filter(|_| bytes[at] == b'%');
        match code.and_then(|code| u8::from_str_radix(code, 16).ok()) {
            Some(byte) => {
                decoded.push(byte);
                at += 3;
            }
            None => {
                decoded.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8(decoded).unwrap_or_else(|_| address.into())
}
