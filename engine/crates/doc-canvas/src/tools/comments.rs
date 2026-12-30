//! The tools for comments.

use super::read::describe;
use super::{Call, Page, Result, answer, call_error, fault, refuse};
use crate::claims::Pending;
use crate::link::Holder;
use crate::words::clip;
use canvas_engine::asks::with_prompt;
use canvas_engine::process::Process;
use canvas_engine::{ToolError, ToolOutput};
use doc_live::{
    Anchor, AnchorPart, Author, Comment, CommentStatus, Edit, Range, Thread, anchor_of,
    find_blocks, find_quote, needs_claude, new_id, origin, time,
};
use doc_markdown::trim;
use doc_model::{Mark, Node, Transform, Visit};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddComment {
    path: String,
    find: Option<String>,
    block_id: Option<String>,
    body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    path: String,
    thread_id: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolve {
    path: String,
    thread_id: String,
}

#[derive(Deserialize)]
pub struct GetFeedback {
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AwaitRequests {
    path: Option<String>,
    timeout_sec: Option<u64>,
}

/// How often to look for new requests, and how often in the files of every document.
const LOOK_AGAIN: Duration = Duration::from_millis(500);
const ALL_FILES: Duration = Duration::from_secs(3);

/// A thread that waits for Claude.
pub struct Request {
    pending: Pending,
    thread: Thread,
}

impl std::fmt::Display for Request {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let place = crate::words::spaced(&describe(&self.thread.anchor));
        write!(f, "{} · thread {}{place}", self.pending.doc, self.thread.id)?;
        let mut comments = self.thread.comments.iter();
        comments
            .try_for_each(|comment| write!(f, "\n  - {}: {}", comment.author.told(), comment.body))
    }
}

impl Call<'_> {
    pub async fn comment(&self, args: AddComment) -> Result<ToolOutput> {
        let page = self.editable(&args.path).await?;
        if trim(&args.body).is_empty() {
            return refuse("A comment needs a body.");
        }
        let node = page.node()?;
        let given = |text: Option<String>| text.filter(|text| !text.is_empty());
        let range = match (given(args.find), given(args.block_id)) {
            (Some(find), _) => find_quote(&node, &find).map_err(call_error)?,
            (None, Some(id)) => {
                let (range, _) = find_blocks(&node, &[id]).map_err(call_error)?;
                if let Some(whole) = whole_block(&node, range.from) {
                    return add_thread(&page, &node, whole, &args.body);
                }
                text_in(&node, range)?
            }
            (None, None) => return refuse("Give find (an exact quote) or blockId."),
        };
        if range.to <= range.from {
            return refuse("A comment needs some text to sit on.");
        }
        let anchor = anchor_of(&node, range).map_err(call_error)?;
        add_thread(&page, &node, Target { range, anchor }, &args.body)
    }

    pub async fn reply(&self, args: Reply) -> Result<ToolOutput> {
        let page = self.savable(&args.path).await?;
        let id = &args.thread_id;
        // An empty reply to a thread that is not there is about the thread.
        thread(&page, id)?;
        if trim(&args.body).is_empty() {
            return refuse("A reply needs a body.");
        }
        let reply = comment_of_claude(new_id('c'), id, &args.body);
        change_thread(&page, id, |thread| {
            if let Some(comments) = thread["comments"].as_array_mut() {
                comments.push(json!(reply));
            }
        })?;
        let summary = json!({ "path": page.path, "threadId": id, "commentId": reply.id });
        Ok(answer(summary, "Replied."))
    }

    pub async fn resolve(&self, args: Resolve) -> Result<ToolOutput> {
        let page = self.savable(&args.path).await?;
        let id = &args.thread_id;
        let summary = json!({ "path": page.path, "threadId": id, "status": "resolved" });
        if thread(&page, id)?["status"] == "resolved" {
            return Ok(answer(summary, "Already resolved."));
        }
        change_thread(&page, id, |thread| thread["status"] = json!("resolved"))?;
        page.live.edit(origin::CLAUDE_META, |tr| remove_mark(tr, id)).map_err(fault)?;
        Ok(answer(summary, "Resolved."))
    }

    /// The threads that wait for Claude, in one document or in all, the oldest question first.
    pub async fn requests(&self, path: Option<&str>) -> Result<Vec<Request>> {
        Ok(match path {
            Some(path) => self.requests_in(&[self.page(path).await?.path]),
            None => self.requests_in(&self.canvas.docs.workspace.documents()),
        })
    }

    fn requests_in(&self, paths: &[String]) -> Vec<Request> {
        let requests = paths.iter().flat_map(|path| {
            let threads = self.canvas.docs.threads(path).into_iter().filter(needs_claude);
            threads
                .filter_map(|thread| Some(Request { pending: Pending::of(path, &thread)?, thread }))
        });
        let mut requests: Vec<_> = requests.collect();
        requests.sort_by(|a, b| a.pending.created_at.cmp(&b.pending.created_at));
        requests
    }

    pub async fn get_feedback(&self, args: GetFeedback) -> Result<ToolOutput> {
        let path = args.path.as_deref().filter(|path| !path.is_empty());
        let mut requests = self.requests(path).await?;
        // Those that another session answers already. In a document that was asked for by name they
        // are listed too, with a word on which to leave alone.
        let link = &self.canvas.link;
        let is_elsewhere =
            |request: &&Request| link.holder(&request.pending) == Some(Holder::Elsewhere);
        let (held, free): (Vec<_>, Vec<_>) = requests.iter().partition(is_elsewhere);
        let free: Vec<_> = free.into_iter().map(|request| &request.pending).collect();
        let mut elsewhere: HashSet<_> = held.iter().map(|request| request.pending.key()).collect();
        elsewhere.extend(link.take(self.engine, &free).lost);
        let is_held = |request: &Request| elsewhere.contains(&request.pending.key());

        let held: Vec<_> = requests.iter().filter(|request| is_held(request)).collect();
        let (count, is_one) = (held.len(), held.len() == 1);
        let note = if held.is_empty() {
            None
        } else if path.is_some() {
            let threads: Vec<_> =
                held.iter().map(|request| format!("thread {}", request.thread.id)).collect();
            Some(format!(
                "Another session is already answering {}. Leave {} to that session unless the person \
                 asks you to take over.",
                threads.join(", "),
                if is_one { "it" } else { "those" }
            ))
        } else {
            Some(format!(
                "{count} more {} with another session; give the doc's path to see {}.",
                if is_one { "is" } else { "are" },
                if is_one { "it" } else { "them" }
            ))
        };
        if path.is_none() {
            requests.retain(|request| !is_held(request));
        }
        let ours = requests.iter().filter(|request| !is_held(request)).count();
        let mut summary = json!({ "count": ours });
        if count > 0 {
            summary["withAnotherSession"] = count.into();
        }
        let asked = if path.is_none() { self.asked_on_all_files().await } else { None };
        let mine =
            if asked.is_some() && requests.is_empty() { None } else { Some(list(&requests)) };
        let text: Vec<_> = asked.into_iter().chain(mine).chain(note).collect();
        Ok(answer(summary, text.join("\n\n")))
    }

    /// What the person asked this session on the page of all files, which is no comment in a document.
    /// The hooks tell Claude of it too, and only the first to ask gets it.
    async fn asked_on_all_files(&self) -> Option<String> {
        let root = self.engine.config.root.clone();
        let heard = move || with_prompt(&root, &Process::claude()?);
        tokio::task::spawn_blocking(heard).await.ok()?
    }

    /// Wait until someone asks Claude something.
    pub async fn await_requests(&self, args: AwaitRequests) -> Result<ToolOutput> {
        let path = args.path.filter(|path| !path.is_empty());
        let page = match &path {
            Some(path) => Some(self.page(path).await?),
            None => None,
        };
        let link = &self.canvas.link;
        let _listening = link.listen(self.engine, page.as_ref().map(|page| &*page.path));
        let _working = page.as_ref().map(|page| page.claude().work("Listening for comments", None));
        let wait = Duration::from_secs(args.timeout_sec.unwrap_or(60).clamp(1, 600));
        let until = Instant::now() + wait;
        let mut looked: Option<Instant> = None;
        loop {
            // The open documents each time, and those that only have files now and then.
            let requests = match &page {
                Some(page) => self.requests_in(std::slice::from_ref(&page.path)),
                None if looked.is_none_or(|at| at.elapsed() > ALL_FILES) => {
                    looked = Some(Instant::now());
                    self.requests(None).await?
                }
                None => self.requests_in(&self.canvas.docs.open_paths()),
            };
            // Each only once: a thread that ends with a person's thanks must not come again and again.
            let mut fresh: Vec<_> =
                requests.into_iter().filter(|request| !link.is_handed(&request.pending)).collect();
            if !fresh.is_empty() {
                let taken: Vec<_> = fresh.iter().map(|request| &request.pending).collect();
                let lost = link.take(self.engine, &taken).lost;
                fresh.retain(|request| !lost.contains(&request.pending.key()));
            }
            if !fresh.is_empty() {
                let summary = json!({ "count": fresh.len(), "timedOut": false });
                return Ok(answer(summary, list(&fresh)));
            }
            if page.is_none()
                && let Some(asked) = self.asked_on_all_files().await
            {
                return Ok(answer(json!({ "count": 1, "timedOut": false }), asked));
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(answer(json!({ "count": 0, "timedOut": true }), "No new requests."));
            }
            tokio::time::sleep(left.min(LOOK_AGAIN)).await;
        }
    }
}

fn list(requests: &[Request]) -> String {
    if requests.is_empty() {
        return "Nothing is waiting on you.".into();
    }
    requests.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n\n")
}

fn comment_of_claude(id: String, thread: &str, body: &str) -> Comment {
    Comment {
        id,
        thread_id: thread.into(),
        author: Author::claude(),
        body: trim(body).into(),
        created_at: time::now(),
        edited_at: None,
        anchor: None,
        status: None,
        to_claude: None,
    }
}

fn no_thread(page: &Page, id: &str) -> ToolError {
    ToolError::new(format!("No comment thread {id} in {}.", page.path))
}

fn thread(page: &Page, id: &str) -> Result<Value> {
    page.live.thread(id).ok_or_else(|| no_thread(page, id))
}

fn change_thread(page: &Page, id: &str, change: impl FnOnce(&mut Value)) -> Result<()> {
    let is_there = page.live.change_thread(id, origin::CLAUDE_META, change);
    if is_there { Ok(()) } else { Err(no_thread(page, id)) }
}

/// What a comment is on.
struct Target {
    range: Range,
    /// It names its `part` when it is on a whole block, which carries no mark.
    anchor: Anchor,
}

fn add_thread(page: &Page, node: &Node, target: Target, body: &str) -> Result<ToolOutput> {
    let Target { range, anchor } = target;
    let id = new_id('c');
    let place = match &anchor.part {
        Some(part) => format!("the {}", part.name),
        None => format!("\"{}\"", clip(&anchor.quote, 80)),
    };
    let is_marked = anchor.part.is_none();
    let first = comment_of_claude(id.clone(), &id, body);
    let thread =
        Thread { id: id.clone(), anchor, status: CommentStatus::Open, comments: vec![first] };
    let mark = Mark::new("comment", json!({ "id": id }).as_object()).map_err(super::failed)?;
    let thread = json!(thread);
    let edit = Edit { thread: Some(&thread), ..Edit::new(origin::CLAUDE_META) };
    let add = |tr: &mut Transform| {
        super::assert_same(&tr.doc, node)?;
        if is_marked {
            tr.add_mark(range.from, range.to, &mark)?;
        }
        Ok(())
    };
    page.live.edit_as(edit, add).map_err(fault)?;
    let summary = json!({ "path": page.path, "threadId": id });
    Ok(answer(summary, format!("Comment {id} added on {place}.")))
}

/// The place of a comment on the block at a position, if it is one that takes no marks: a drawing, a
/// picture, code. It is made as `blockAnchor` in `packages/core/src/block-comment.ts` makes it.
fn whole_block(doc: &Node, at: usize) -> Option<Target> {
    let mut found = None;
    doc.visit_between(at, at + 1, |visit| {
        if visit.at == at && found.is_none() {
            found = Some(visit.node.clone());
        }
        true
    });
    let block = found?;
    let given = |names: &[&str]| {
        let all = names.iter().map(|name| block.attrs().text(name).to_owned());
        all.into_iter().find(|text| !text.is_empty()).unwrap_or_default()
    };
    let (name, words) = match block.name() {
        "image" => ("image", given(&["alt", "src"])),
        "diagram" => ("diagram", given(&["alt", "src"])),
        "chart" => ("chart", given(&["title", "src"])),
        "blockMath" => ("formula", given(&["latex"])),
        "embed" => ("embed", given(&["title", "src"])),
        "horizontalRule" => ("line", String::new()),
        "codeBlock" => ("code block", block.all_text()),
        _ => return None,
    };
    let size = |text: &str| text.encode_utf16().count();
    let first = words.split('\n').map(trim).find(|line| !line.is_empty()).unwrap_or_default();
    let mut left = 80;
    let text = first.chars().take_while(|letter| {
        left -= letter.len_utf16() as i32;
        left >= 0
    });
    let text: String = text.collect();
    let range = if block.name() == "codeBlock" {
        // A block with no words has nothing that finds it again.
        let before = words.split_once(&*text).filter(|_| !text.is_empty())?.0;
        let from = at + 1 + size(before);
        Range { from, to: from + size(&text) }
    } else {
        Range { from: at, to: at + block.size() }
    };
    let mut anchor = anchor_of(doc, range).ok()?;
    let text = Some(text).filter(|text| !text.is_empty());
    anchor.part = Some(AnchorPart { diagram: String::new(), name: name.into(), text });
    Some(Target { range, anchor })
}

/// The text in some blocks, from the first to the last of it.
fn text_in(doc: &Node, blocks: Range) -> Result<Range> {
    let mut range: Option<Range> = None;
    doc.visit_between(blocks.from, blocks.to, |visit| {
        let Visit { node, at, .. } = visit;
        if node.is_text() || (node.is_inline() && node.is_leaf()) {
            let from = range.map_or(at, |range| range.from);
            range = Some(Range { from, to: visit.end() });
        }
        true
    });
    match range {
        Some(range) => Ok(range),
        None => refuse("That block has no text to comment on. Comment on the text near it."),
    }
}

/// Take a comment off its text.
pub fn remove_mark(tr: &mut Transform, id: &str) -> doc_live::Result<()> {
    let end = tr.doc.content().size();
    let is_it = |mark: &Mark| mark.name() == "comment" && mark.attrs().text("id") == id;
    Ok(tr.remove_marks(0, end, is_it)?)
}
