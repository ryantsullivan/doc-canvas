# Plan

What doc-canvas is for, what is settled, and what comes next. Where another note here says something else, this plan
holds. [PARITY.md](PARITY.md) lists the features. It does not say how good the documents are.

## What it is

A live document editor for a person and Claude, where every document stays a Markdown file in the repository.

- **A general editor.** Any Markdown document, with no kind put first.
- **Its own plugin**, with nothing shared with other editors outside the canvas suite. It ships prebuilt.
- **Claude edits directly while drafting**, and suggests once a document has content or is in review. The person can
  switch this for each document.
- **Open suggestions live in side files**, so the Markdown reads clean in the git host.
- **Comments and suggestions are our own**, on Tiptap's open-source core.
- **Looks come from kit plugins.** doc-canvas ships only a neutral one.

**The first draft is Claude's.** Every document should first be drafted by Claude and be 90% of the way there.
Everything for building one by hand stays, and the goal is that Claude does most of it.

- **A new document** asks what it should say and Claude drafts it. A blank page is the second choice.
- **The draft is whole**: written in one go from what is in the project, with at most one question before it, no
  hint of a template left in it, and a comment where a fact is missing.
- **The measure** is how much of the draft people keep unchanged, with 90% as the goal.

**The format stays Markdown.** It is readable in git and works offline.

## Next

1. The shared comment code and the chat panel, when these parts are next touched.
2. Whatever the first people who use it find missing.

Not on any list yet: tabs, and chips for a date, a person or a choice.

## Settled

- **Suggesting mode** tracks every change.
- **The sources of facts** are in the side folder that holds comments. Exports leave them out.
- **Claude keeps a style file** in the repository, with a yes for each rule.
- **Tests with the real Claude** are run by hand, once for each round and each new model.

## Unproven

- How much of a first draft people keep. The guide for it is written, and the eval `first-draft-whole` has not run
  with the real Claude yet.
- A comment that wakes the real Claude. It passes with a stand-in model.
- Word files that Word itself opens and saves. They were tried with LibreOffice.

## Left out

- Several people editing live, which needs a shared server.
- Scores from simulated readers, and autocomplete while typing.
- Comments pulled in from the git host, since the plugin contacts no network.
- Page layout such as columns and running headers. That is Word's work.
