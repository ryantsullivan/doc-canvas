//! What each tool does. `tools.json` has their names, descriptions and arguments.

mod arguments;
pub mod blocks;
mod comments;
mod drawings;
mod exports;
mod facts;
mod moves;
mod read;
mod reshape;
mod review;
mod sections;
mod style;
mod word;
mod write;

use crate::Canvas;
use crate::hints;
use crate::presence::{Claude, OneOf};
use crate::words::clip;
use crate::workspace::read_document;
use crate::writers::{ARGUMENT, Hand};
use canvas_engine::home::{everything, wants_everything};
use canvas_engine::{Content, Engine, LiveDoc, ToolError, ToolOutput};
use doc_live::{
    Edit, Fault, Live, Range, ReviewState, Revised, Suggestion, assign_block_ids, is_empty,
    list_suggestions, origin,
};
use doc_model::{Node, Transform};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::io::ErrorKind;
use std::sync::Arc;

pub type Result<T> = std::result::Result<T, ToolError>;

/// A mistake that Claude can fix.
fn refuse<T>(message: impl Into<String>) -> Result<T> {
    Err(ToolError::new(message))
}

/// Something that Claude cannot do much about.
fn failed(error: impl std::fmt::Display) -> ToolError {
    ToolError::new(format!("The studio hit an error: {error}"))
}

fn call_error(error: doc_live::Error) -> ToolError {
    match error {
        doc_live::Error::Call(message) => ToolError::new(message),
        error => failed(error),
    }
}

fn fault(error: Fault) -> ToolError {
    match error {
        Fault::Document(error) => call_error(error),
        Fault::File(error) => failed(error),
    }
}

/// An answer: a summary that programs can read, and text for Claude.
fn answer(summary: Value, text: impl Into<String>) -> ToolOutput {
    let content = vec![Content::Text(summary.to_string()), Content::Text(text.into())];
    ToolOutput { content, structured: None }
}

fn unknown_block(id: &str) -> String {
    format!("No block with id {id}. Read the outline again for current ids.")
}

/// Whether Claude changes the document itself or suggests to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Direct,
    Suggest,
}

impl Mode {
    fn name(self) -> &'static str {
        if self == Self::Direct { "direct" } else { "suggest" }
    }
}

/// One text or several.
#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
enum OneOrMore {
    One(String),
    More(Vec<String>),
}

impl OneOrMore {
    fn into_vec(self) -> Vec<String> {
        match self {
            Self::One(text) => vec![text],
            Self::More(texts) => texts,
        }
    }
}

/// An open document that a tool works on.
struct Page {
    path: String,
    live: Arc<Live>,
    shared: Arc<LiveDoc>,
    /// Whose call it is, when there are several Claudes.
    hand: Option<Arc<Hand>>,
}

impl Page {
    fn node(&self) -> Result<Node> {
        self.live.node().map_err(fault)
    }

    /// Whether a change is made or suggested, from what the person chose for the document and what
    /// Claude asks for. `is_new` is for what adds to the text and changes none of it.
    fn decide(&self, is_new: bool, asked: Option<Mode>) -> Result<Mode> {
        let is_draft = self.live.review_state() == ReviewState::Draft;
        let mode = self.live.meta("claudeMode");
        let is_suggest = mode == "suggest";
        match asked {
            Some(Mode::Suggest) => Ok(Mode::Suggest),
            _ if mode == "direct" => Ok(Mode::Direct),
            Some(Mode::Direct) if is_suggest => refuse(
                "This doc is set to suggestions only. Make the change as a suggestion, or ask the \
                 person to switch the mode in the canvas.",
            ),
            Some(Mode::Direct) if !is_draft => refuse(format!(
                "This doc is {}, so changes are suggestions. Leave out mode, or use mode \"suggest\".",
                self.live.review_state().name()
            )),
            Some(Mode::Direct) => Ok(Mode::Direct),
            None if is_suggest => Ok(Mode::Suggest),
            None if is_empty(self.node()?.content()) => Ok(Mode::Direct),
            None if is_draft && (is_new || self.live.is_claudes_draft().map_err(fault)?) => {
                Ok(Mode::Direct)
            }
            None => Ok(Mode::Suggest),
        }
    }

    /// One change of Claude, as a suggestion or not. Nothing changes when it fails.
    fn change<T>(
        &self,
        suggestion: Option<&Suggestion>,
        change: impl FnOnce(&mut Transform) -> doc_live::Result<T>,
    ) -> Result<T> {
        self.write(suggestion, None, change).map_err(fault)
    }

    /// A change of Claude. Those of one `run` are undone together.
    fn write<T>(
        &self,
        suggestion: Option<&Suggestion>,
        run: Option<&str>,
        change: impl FnOnce(&mut Transform) -> doc_live::Result<T>,
    ) -> std::result::Result<T, Fault> {
        let writer = self.hand.as_ref().map_or("", |hand| hand.id());
        let edit = Edit { suggestion, writer, run, ..Edit::new(origin::TOOL) };
        let Some(hand) = &self.hand else { return self.live.edit_as(edit, change) };
        self.live.edit_as(edit, |tr| {
            let before = tr.doc.clone();
            let result = change(tr)?;
            assign_block_ids(tr)?;
            hand.take(&self.path, &before, &tr.doc).map_err(doc_live::Error::Call)?;
            Ok(result)
        })
    }

    /// Refuse what changes a whole document while others write in it.
    fn assert_alone(&self) -> Result<()> {
        if self.hand.as_ref().is_none_or(|hand| hand.is_alone(&self.path)) {
            return Ok(());
        }
        refuse(
            "Other Claudes are writing in this doc, and this would change all of it. Keep to your own section, \
             and leave this to the one who gave you your work.",
        )
    }

    /// Show Claude in the page.
    fn claude(&self) -> Claude<'_> {
        let one_of = self.hand.as_deref();
        let one_of = one_of.map(|hand| OneOf { hand, path: &self.path, shared: &self.shared });
        Claude { live: &self.live, presence: self.shared.awareness(), one_of }
    }
}

/// Refuse a change that was planned for a document that the person has changed since.
fn assert_same(now: &Node, planned: &Node) -> doc_live::Result<()> {
    if now == planned {
        return Ok(());
    }
    let message = "The page changed at the same moment. Read it again, then try again.";
    Err(doc_live::Error::Call(message.into()))
}

/// The summary of a change, with the id of the suggestion that it made.
fn with_suggestion(mut summary: Value, suggestion: Option<&Suggestion>) -> Value {
    if let Some(suggestion) = suggestion {
        summary["suggestionId"] = suggestion.id.clone().into();
    }
    summary
}

fn suggestion(reason: &str) -> Suggestion {
    Suggestion {
        id: doc_live::new_id('s'),
        author: doc_live::Author::claude(),
        reason: doc_markdown::trim(reason).into(),
        created_at: doc_live::time::now(),
    }
}

impl Page {
    /// A suggestion in place of one of Claude's own, or a new one. It keeps the id, and so its thread. One
    /// of which more stays open keeps its reason too.
    fn revision_of(&self, revised: Option<&Revised>, reason: &str) -> Suggestion {
        let new = suggestion(reason);
        match revised {
            Some(revised) if revised.is_part() => self.open_suggestion(revised.id(), reason),
            Some(revised) => Suggestion { id: revised.id().into(), ..new },
            None => new,
        }
    }

    /// One of Claude's own open suggestions, as it is.
    fn open_suggestion(&self, id: &str, reason: &str) -> Suggestion {
        let known = self.live.suggestion(id);
        known.unwrap_or_else(|| Suggestion { id: id.into(), ..suggestion(reason) })
    }
}

/// What the suggestions changed that a new one takes the place of: Claude can have written the new text
/// from the file, which does not have them.
fn replaced(node: &Node, revised: &Revised) -> String {
    let open = list_suggestions(node).into_iter().filter(|open| revised.ids().contains(&open.id));
    let short = |text: &str| clip(text, 80);
    let list = open.map(|open| match (&*open.deleted, &*open.inserted) {
        ("", new) => format!("added \"{}\"", short(new)),
        (old, "") => format!("removed \"{}\"", short(old)),
        (old, new) => format!("\"{}\" for \"{}\"", short(new), short(old)),
    });
    let list: Vec<_> = list.collect();
    if revised.is_part() {
        return format!(
            "What else that suggestion changes is as it was. Its parts: {}.",
            list.join("; ")
        );
    }
    format!("It takes the place of what you suggested there before: {}.", list.join("; "))
}

/// What rewriting a passage did.
enum Rewritten {
    Same,
    /// The new text is the one without Claude's own open suggestion.
    TakenBack(String),
    Changed(usize),
}

impl Page {
    /// Change a passage of the document as it was read. An open suggestion of Claude's own there goes.
    fn rewrite(
        &self,
        node: &Node,
        range: Range,
        revised: Option<&Revised>,
        by: Option<&Suggestion>,
        change: impl Fn(&mut Transform, Range) -> doc_live::Result<usize>,
    ) -> Result<Rewritten> {
        let Some(revised) = revised else {
            let changes = self.change(by, |tr| {
                assert_same(&tr.doc, node)?;
                change(tr, range)
            })?;
            return Ok(if changes == 0 { Rewritten::Same } else { Rewritten::Changed(changes) });
        };
        // When nothing new comes in its place, that is a step of its own to undo, not one of a suggestion.
        let mut trial = Transform::new(node.clone());
        let is_new = revised.replace(&mut trial, &change).map_err(call_error)? > 0;
        let changes = self.change(by.filter(|_| is_new), |tr| {
            assert_same(&tr.doc, node)?;
            revised.replace(tr, &change)
        })?;
        Ok(match changes {
            0 => Rewritten::TakenBack(revised.id().into()),
            changes => Rewritten::Changed(changes),
        })
    }
}

/// A call of a tool.
pub struct Call<'a> {
    pub canvas: &'a Canvas,
    pub engine: &'a Arc<Engine>,
    hand: Option<Arc<Hand>>,
}

impl<'a> Call<'a> {
    pub fn new(canvas: &'a Canvas, engine: &'a Arc<Engine>) -> Self {
        Self { canvas, engine, hand: None }
    }
}

impl Call<'_> {
    pub async fn run(mut self, name: &str, mut args: Value) -> Result<ToolOutput> {
        let writer = args.as_object_mut().and_then(|args| args.remove(ARGUMENT));
        if let Some(id) = writer.as_ref().and_then(Value::as_str).filter(|id| !id.is_empty()) {
            self.hand = Some(Arc::new(self.canvas.writers.arrive(id)));
        }
        let tool = self.canvas.tools.iter().find(|tool| tool.name == name);
        let Some(tool) = tool else { return refuse(format!("There is no tool named `{name}`.")) };
        if let Err(problem) = arguments::check(&tool.input_schema, &args, "") {
            return refuse(format!("Check the arguments: {problem}."));
        }
        match name {
            "list_docs" if wants_everything(&args) => Ok(everything(self.engine).await),
            "open_doc" => self.open_doc(arguments(args)?).await,
            "list_docs" => self.list_docs().await,
            "search_docs" => self.search_docs(arguments(args)?).await,
            "read_doc" => self.read_doc(arguments(args)?).await,
            "get_selection" => self.get_selection(arguments(args)?).await,
            "write_section" => self.write_section(arguments(args)?).await,
            "propose_edit" => self.propose_edit(arguments(args)?).await,
            "move_blocks" => self.move_blocks(arguments(args)?).await,
            "reshape" => self.reshape(arguments(args)?).await,
            "take_back" => self.take_back(arguments(args)?).await,
            "add_block" => self.add_block(arguments(args)?).await,
            "comment" => self.comment(arguments(args)?).await,
            "cite" => self.cite(arguments(args)?).await,
            "offer_rule" => self.offer_rule(arguments(args)?).await,
            "reply" => self.reply(arguments(args)?).await,
            "resolve" => self.resolve(arguments(args)?).await,
            "get_feedback" => self.get_feedback(arguments(args)?).await,
            "await_requests" => self.await_requests(arguments(args)?).await,
            "settle" => self.settle(arguments(args)?).await,
            "set_claude_mode" => self.set_claude_mode(arguments(args)?).await,
            "set_review_state" => self.set_review_state(arguments(args)?).await,
            "draw" => self.draw(arguments(args)?).await,
            "edit_drawing" => self.edit_drawing(arguments(args)?).await,
            "look" => self.look(arguments(args)?).await,
            "check" => self.check(arguments(args)?).await,
            "export" => self.export(arguments(args)?).await,
            "import_review" => self.import_review(arguments(args)?).await,
            _ => refuse(format!("There is no tool named `{name}`.")),
        }
    }

    /// The path of a document, as it is named everywhere.
    fn path(&self, path: &str) -> Result<String> {
        if path.is_empty() {
            return refuse("A path is required.");
        }
        let workspace = &self.canvas.docs.workspace;
        let path = workspace.document(path).map_err(|error| ToolError::new(error.to_string()))?;
        workspace.resolve_real(&path).map_err(|error| ToolError::new(error.to_string()))?;
        Ok(path)
    }

    /// A document that is there, opened when it is not open yet.
    async fn page(&self, path: &str) -> Result<Page> {
        let path = self.path(path)?;
        let is_open = self.canvas.docs.get(&path).is_some();
        if !is_open && !self.canvas.docs.workspace.root().join(&path).exists() {
            return refuse(format!("There is no doc at {path}. Use open_doc to create it."));
        }
        self.open(path).await
    }

    async fn open(&self, path: String) -> Result<Page> {
        let docs = &self.canvas.docs;
        if docs.get(&path).is_none()
            && let Err(error) = read_document(&docs.workspace.root().join(&path))
            && error.kind() == ErrorKind::InvalidData
        {
            return refuse(format!(
                "{path} is not saved as UTF-8 text, and opening it could damage it. Convert it to \
                 UTF-8 without changing its words; then try again."
            ));
        }
        let key = canvas_engine::doc_key(crate::KIND, &path);
        let shared = self.engine.docs.open(&key).await.map_err(failed)?;
        let live = self.canvas.docs.get(&path).ok_or_else(|| failed("the doc did not open"))?;
        let page = Page { path, live, shared, hand: self.hand.clone() };
        // Claude is there before it changes anything, so that the page knows whose changes they are.
        page.claude().arrive();
        Ok(page)
    }

    /// A document that Claude can change.
    async fn editable(&self, path: &str) -> Result<Page> {
        let page = self.savable(path).await?;
        if page.live.has_conflict() {
            return refuse(format!(
                "{} has git conflict markers. The person resolves them in the canvas first; then try \
                 again.",
                page.path
            ));
        }
        if page.live.is_gone() {
            return refuse(format!(
                "The file {} was moved or deleted while it was open. Work in the file it is in now, or \
                 ask the person to keep it here, in the canvas.",
                page.path
            ));
        }
        if hints::is_unwritten(&self.canvas.docs, &page.path, &page.node()?) {
            page.live.begin_draft().map_err(fault)?;
        }
        Ok(page)
    }

    /// A document whose review and comments can be saved, also while its file has git conflicts.
    async fn savable(&self, path: &str) -> Result<Page> {
        let page = self.page(path).await?;
        if page.live.is_not_utf8() {
            return refuse(format!(
                "The file {} was changed while it was open and is not UTF-8 text any more. Convert it \
                 to UTF-8 without changing its words; then try again.",
                page.path
            ));
        }
        Ok(page)
    }

    fn url(&self, path: &str) -> String {
        self.engine.link(&format!(
            "doc={}",
            canvas_engine::encode_query(&canvas_engine::doc_key(crate::KIND, path))
        ))
    }
}

fn arguments<T: DeserializeOwned>(args: Value) -> Result<T> {
    T::deserialize(args).or_else(|error| refuse(format!("Check the arguments: {error}.")))
}
