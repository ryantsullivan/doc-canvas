# doc-canvas

Write plans, specs and reports with AI on one live page. doc-canvas is a plugin for Claude Code. You
and the AI work on the same document at the same time: you in the browser, the AI through Claude Code. Every
document is a plain Markdown file in your repo, and exports to Word, PDF and an offline review copy.

It is for people who keep documents next to their code, and who want AI as a co-writer without giving
up control of the text or the file.

![A proposal open in the canvas, with two suggestions from the AI and a question the AI has answered beside the text](assets/readme/canvas.png)

## Install

```sh
claude plugin marketplace add ryantsullivan/canvas-suite
claude plugin install doc-canvas@canvas-suite
```

Then start Claude Code, or restart it. The first line adds [canvas-suite](https://github.com/ryantsullivan/canvas-suite),
the list that the canvas plugins are installed from, and is needed only once. To check the installation, run
`claude plugin list`: it shows `doc-canvas@canvas-suite` as enabled.

You need Windows, or Linux on a 64-bit Intel or AMD computer, with
[Claude Code](https://code.claude.com/docs/en/overview), Git and Node 20.19 or later. There is nothing to build, and the plugin fetches nothing from the network when it runs.

To update later, run these two, then restart Claude Code:

```sh
claude plugin marketplace update canvas-suite
claude plugin update doc-canvas@canvas-suite
```

Or have it update by itself: type `/plugin` in Claude Code, open **Marketplaces**, choose canvas-suite and turn on
auto-update.

If you installed it before by cloning it into Claude Code's skills folder, remove that copy first, so that you do not
have two. Close Claude Code, delete the folder `.claude/skills/doc-canvas` in your home folder, then install as above.

Without GitHub, copy a folder that holds the plugin to `.claude/skills/doc-canvas` in your home folder. To try it in
one session only, keep the folder anywhere and name it when you start Claude Code: `claude --plugin-dir <folder>`.

To remove the plugin, run `claude plugin uninstall doc-canvas@canvas-suite`. Your documents are not in it, so they
stay as they are.

## Your first document

1. Start `claude` in the repo you want to write in, and trust the folder when it asks.
2. Ask for a document in your own words, such as "Write a proposal for later opening hours at the library,
   in docs/opening-hours.md, and open it in the canvas".
3. Allow the doc-canvas tools if Claude Code asks, then open the link it gives you. It starts with
   `http://127.0.0.1:4417`.
4. Read, type and comment while the AI drafts a section at a time. Saving is automatic, a moment after each
   change, and the top bar says "Saved" once the file has it.
5. Open the Export menu at the top of the page and download a Word file or a review copy.

The AI can start from anything it can read in your repo, such as notes, code or a CSV file, and from a
Markdown document you already have.

To begin one from the canvas instead, press All files at the top left of the page, type a title and press
Enter. The title is on the page, and the cursor waits below it. Ask the AI for a draft, start from a template,
or write. In a template, the AI can fill in the hints for you. There are templates for a memo, meeting notes, a project plan, a product requirements
document, a design doc, an architecture decision record and a runbook.

![A new document with only its title, and buttons for a draft by the AI and for templates](assets/readme/start.png)

**Start from files**, beside it, is for when you have material already: drop in files, or name some of the
project, and the AI writes a first version from them. The page of the new document says how far the AI is.

To say in a few words what a new document is for, press `Ctrl Alt N`. There you also choose the file's name,
its folder and a template. Create and draft has the AI write it, and Create without a draft leaves that to you.

To add your team's own templates, commit Markdown files to `.doc-canvas-templates/`, with a `title` and a
`description` in the frontmatter. `{{ title }}` in the text becomes the document's name, and an `order`
number puts a template before the others.

## What it does

### Work with AI on the same documents

Your typing, the AI's edits, changes made to the file in another editor and git pulls all merge into the
same live document. While the AI works, you see its cursor and the passage it is on.

For a long draft, ask for several writers, such as "write the five vendor sections at the same time". The AI writes
the opening, and gives each section to a helper with a brief of its own. You see them all work at once, as AI 2,
AI 3 and so on. Each can change only its own section and take back only its own changes, and the AI makes it one
text at the end. This is faster than one writer, and uses more of your Claude plan.

A draft that the AI starts is its own to improve until you edit it or comment on it. From then on, and in any
document that already has content, the AI's edits arrive as suggestions: insertions and deletions in the text,
each with a card that gives a one-line reason and has a button to accept it and one to reject it. You can
also settle all of them at once. Ask the AI to improve one that is still open, and the new version takes its
place. Switch from Editing to Suggesting, and your own changes are tracked the
same way: words, formatting, headings, lists, paragraphs that you split or join, boxes that you check, columns,
blocks that you move and pictures that you delete. The part as it was is struck out, with the part as it would be
below it. Code is suggested a whole block at a time. Only a blank paragraph, row or table is there at once. A
reload keeps you in Suggesting. When the file changes outside the canvas, open suggestions stay on their words. Words that you
cut keep theirs when you paste them into the same document; other places get the text without suggestions. A
code block cannot hold a suggestion, so decide it before you turn its paragraph into code.

![A sentence with words the AI suggests removing, and a card with the reason and the accept and reject buttons](assets/readme/suggestion.png)

You decide how the AI's edits land, from the AI menu at the top of the page:

| Mode           | What happens                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Auto           | The AI writes directly in a document with nothing but a title or a template's hints, in a draft of its own that you have not edited or commented on, and in a new section of a draft. Otherwise it suggests. |
| Always suggest | Every edit is a suggestion.                                                                                                                                                                                  |
| Edit directly  | The AI edits the text directly.                                                                                                                                                                              |

The AI can still improve a suggestion that you have not decided on, also a few words of a long one, or take it
back. When it joins paragraphs or moves a section, the comments on them go along.

"Undo the AI's last change", in the same menu, takes it back in one step. `Ctrl Z` brings it back. Right after you accept a
suggestion, it takes that back first, and the suggestion is open again. What you wrote in the same place since
then stays, and where you changed a word that the AI had changed in your sentence, the sentence stays as you left it. When a whole section by the AI goes, the suggestions you accepted in it go too, and the message
says so. Accepting and rejecting is yours: the AI does it only when you ask it to in the session.
The AI is told never to invent a fact, a number or a date. Where one is missing, it leaves a comment asking
for it.

### Ask AI about anything

Select some text and press Ask AI, or write a comment that mentions `@ai`. The AI reads the
request, changes the text or answers in the thread, and goes back to waiting, so you do not need to return
to the terminal. Comments have replies, and threads can be resolved and reopened. The bar at
the foot of the window counts the open ones and goes from one to the next.

![Selected text with a toolbar for formatting, commenting and asking the AI](assets/readme/ask-claude.png)

On All files, Ask AI sends a request about any file or about none, and the answer comes back on that page.
Waiting for you, at the top of it, leads to every file where the AI left a suggestion or an answer.

The AI menu says whether the AI is listening, and so does the bar at the foot of the window while something
waits for the AI. If it is busy, your comments wait for it. Only comments
written in your own canvas wake the AI. Comments that arrive with a git pull wait until your next message.

### Diagrams you can correct yourself

Ask for a diagram and the AI draws it with the canvas's own shapes and colors, looks at the result and
fixes what does not fit. Double-click a label to change it, or select the diagram and press Enter. You can comment on one part of a diagram,
and turn a Mermaid block into a diagram you can edit.

![A flow diagram in a document, with one of its labels being edited](assets/readme/diagram.png)

### Charts from your data

Bar, stacked bar, line, area, scatter and pie charts come from a CSV file in the repo or from rows kept
in the document. The numbers are always read from the data, never typed into a picture.

To make a chart yourself, choose Chart in the Insert menu and fill in its rows, or paste them from a
spreadsheet. Double-click a chart to change its rows, its kind or its title. The rows of a CSV
file are changed in the file.

The AI can also draw any other kind of chart: a waterfall, a heat map, a population pyramid, or bands as wide as
what flows through them. Its numbers stay rows too. Select it and choose Edit numbers, or click a number in it,
and the drawing follows what you type. These rows are kept in the drawing and do not follow a file.

A chart can also say what to look at. Under "Point things out", add a subtitle, name the bars or lines that
keep their color while the rest turns gray, put a few words at a bar or a point, draw a line for a target, or
shade a part: the values below a limit, the months of a test, or the gap between two lines. A line chart with few points says every
value and names each line at its end. The AI does the same when it makes a chart.

![A bar chart of visits by day, drawn from a CSV file](assets/readme/chart.png)

### Parts of your other files

With the other canvases installed, a document can show a slide of a deck, a range or a chart of a workbook, an
artboard of a design, or a clip. Ask the AI for it, or choose "Place in another file" on the page of every
file. The part stays live: when its file changes, the document shows the change. The document keeps only the
path and the name of the part. Word, PDF and review copies hold a picture of the part as it was then, and of
a clip its first frame.

A section of a document can be shown in other files the same way. It is drawn as plain text, with a box where
a picture, chart or diagram is.

### Every block from the keyboard

Type `/` for headings, lists, tables, callouts, toggles, code, math, charts, footnotes and images. `/` also asks
the AI for a diagram, a chart or some text right where you are. Markdown works as you type, and what you
paste from other editors and web pages keeps its headings, lists, bold and italics without their fonts
and colors. Insert at the top of the page has the same blocks as a menu, the command menu has every
action, and you can drag blocks, and single items of a list, by their handle. `Ctrl Shift ↑` and `Ctrl Shift ↓`
move them too.

What you copy goes into other programs with its formatting, or as plain words where only those fit. Copy as
Markdown, in the right-click menu and the command menu, gives the Markdown.

Paste, drop or insert a picture. Click it to change its size, replace it, describe it for people who cannot
see it, or comment on it; you can also pull its edges. Pictures from other websites are not loaded, so that
no website learns who opens the document: add a copy instead.

A web page from the repo, or one the AI writes, shows in a sandboxed
frame.

### Right-click for what fits the place

Right-click anywhere in the page, or press `Shift F10`, for the actions that apply there: paste, cut and
copy what you selected, undo and redo, accept a suggestion, open a link, add or move a table row, and comment on a paragraph or ask
the AI about it. Comment and suggestion cards and the headings in the outline have a menu too; from the
outline you can copy a whole section or ask the AI about it.

![The menu that opens on a right-click in a table, with actions for the clipboard, comments, rows and columns](assets/readme/right-click.png)

For the browser's own menu, with its spelling suggestions, hold Shift and right-click.

### Find your way between documents

All files, at the top left of the page, shows your documents with their first lines, their length and
when they last changed. With the other canvases installed, their files are there too. A Markdown file that was never
opened here waits under **Other Markdown files**. The search looks in the titles and in the words inside every file,
and shows the lines that it found, each opening the file at the words. The command menu finds files in the same way. Rename, duplicate or delete one there, from its menu or with a right-click. Undo brings
a deleted document back, with its comments and suggestions. Later, look under **Deleted** at the top of the page.

![The page of all files, with a picture of each document](assets/readme/home.png)

The title at the top of the page renames the document's heading where it stands. Type `@` to link to another
document, and see which documents link back. There is an outline beside the page, find and replace, and search
across every document in the repo. The Review menu at the top marks
a document as a draft, in review or approved.

### Go back to an earlier version

Version history lists the commits that changed the document, and versions that the canvas saves every five
minutes while you work. Look at any of them to see what it added and removed, and restore it. The current text
is saved as a version first, with its open suggestions, and Undo brings both back.

![The version history panel, with an older version shown on the page](assets/readme/history.png)

### Teach the AI how you write

Reject a suggestion, and the AI hears about it before it writes again. When several point to the same
preference, such as "Write about, not approximately", the AI asks on the page whether to follow it from now on.
Change the words first if you like. A rule is kept only when you say yes, and one you turned down is not asked
again.

The rules are in `writing-style.md` at the top of your repo. It is a document like any other: change it, delete
from it, or write it yourself before you start.

### Try it on a reader

Before you share a document, ask the AI to read it as the person who will get it, for example
`/doc-canvas:read-as docs/plan.md a finance lead with two minutes`. The AI looks at the page as that reader
sees it, pictures and all, and leaves up to seven comments where they would stop or ask. It changes nothing.

### Ask for a whole new version

Ask for something large, such as "cut this to two pages" or "put the decision first". The AI drafts the whole
document anew, and each section that changes is one suggestion. In the bar at the foot of the page, **New** shows
the page as it would read, **Old** as it was, and **Changes** what differs. Take all of it, or accept some
sections and reject others. Comments stay with their words, also when a passage moves.

### See where a fact comes from

When the AI drafts from your files, it notes the source of each figure, date and name. Those words get a faint
dotted line under them. Click one to see its source and what the source says, and to open a link or another document.

![A fact with a dotted line under it, and a card that names its file and lines](assets/readme/facts.png)

- **A source that changes is noticed.** Correct a number in your CSV, and the words that came from it get a
  strong line, here and in the status bar. Keep them as they are with **Still right**, or press **Ask AI**.
- **A fact without a source says so,** with a dashed line. Add one yourself: a file and its line, a link, or who
  said it.

Sources are kept beside the document and never in it. An export leaves them out, and the AI tells you before one
if a source changed.

### Export

Before the AI exports, it checks for broken links, images without alt text, and secrets such as tokens. When
you download a Word file yourself, the page says if a picture has no alt text.

| Format      | What you get                                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown    | The text of the document, copied or downloaded                                                                                                                                      |
| Word        | A `.docx` file with your comments, formulas and charts that Word can edit, and diagrams as pictures. A chart with notes or shaded parts is a picture too. Open suggestions stay out |
| Review copy | One HTML file that works offline, where reviewers read and add comments without installing anything                                                                                 |
| PDF         | **Print or save as PDF** opens the print dialog of your browser with the document alone. Open suggestions stay out, and the canvas says so                                          |

What you export from the canvas is a download. What the AI exports goes to the `exports/` folder beside the
document, which git ignores. A Word file names you as its author, with the name that git has for you. Without one it
names nobody.

A reviewer sends back the review file that the review copy saves. Put it in your repo, and
`/doc-canvas:review` brings their comments into the document.

A Word file comes back the same way. Word tracks what reviewers change in it, and their changes become
suggestions under their names, their comments become threads, and what they resolved is resolved. This also works
when the document has changed since you sent it. The AI tells you which changes no longer fit, and how many
changes of only the formatting were left out. When somebody changed the numbers of a chart in Word, the AI gets
the new rows and suggests what changed. A file you import twice adds nothing the second time.

![The export menu, with Markdown, Word, the review copy and PDF](assets/readme/export.png)

### Your own brand

A brand kit changes the colors, fonts and logo of the canvas
and its exports. It is a separate plugin, so a team can share one. `/doc-canvas:kit` helps you make it, and
the View menu lists every kit you have installed. While you work on a kit, set `DOC_CANVAS_KIT_PATH` to the
full path of its folder before you start Claude Code.

### Light and dark

The canvas follows your system, or the choice you make under Theme in the View menu, which every canvas on the
same address then uses. Diagrams and charts change with
it. Pictures and embedded pages keep their own colors.

![The same diagram page in the dark theme](assets/readme/dark.png)

## Commands

You can ask for all of this in plain words. The commands are shortcuts:

| Command                                           | What it does                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| `/doc-canvas:new [template] "<title>"`            | Creates a document and opens it                                                |
| `/doc-canvas:review [path] [review file]`         | Works through review comments, and brings in an offline review                 |
| `/doc-canvas:read-as [path] <who>`                | Reads the document as someone would, and comments where they would stop        |
| `/doc-canvas:export [path] [html\|pdf\|docx\|md]` | Checks the document, then exports it                                           |
| `/doc-canvas:kit [what to change]`                | Makes or changes a brand kit                                                   |
| `/doc-canvas:watch [minutes]`                     | Waits for comments where they cannot wake the AI (see When something is wrong) |

The plugin also has a `doc-reviewer` agent. Ask for "an independent review of this doc" and it reads the
document cold and lists what would stop it from landing, without editing.
Its `section-writer` agent writes one section of a long draft while others write theirs.

### Keys

`Ctrl K` opens the command menu, which has every action, and `Ctrl /` lists every key. On a Mac, use Cmd in
place of Ctrl and Option in place of Alt. Option types letters there, so to comment use `Cmd Option M`, to
Ask AI `Cmd Option K`, and to undo the AI's last change `Cmd Option Z`.

| Keys                 | Action                                        |
| -------------------- | --------------------------------------------- |
| `Ctrl K`             | Command menu, or a link when text is selected |
| `Ctrl /`             | All keyboard shortcuts                        |
| `Ctrl P`             | Go to another document                        |
| `Ctrl Alt N`         | New document                                  |
| `Alt M`              | Comment on the selection, or on the paragraph |
| `Alt A`              | Ask AI about the selection                    |
| `Alt Z`              | Undo the AI's last change                     |
| `Ctrl Alt .`         | Next suggestion                               |
| `Ctrl Alt Shift S`   | Switch between Editing and Suggesting         |
| `Ctrl Alt Enter`     | Accept the suggestion at the cursor           |
| `Ctrl Alt Backspace` | Reject the suggestion at the cursor           |

## Where a document is kept

For a document at `docs/plan.md`:

| Path                | What it holds                                                                                                                                                              | Commit it |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `docs/plan.md`      | The document. Open suggestions are not in it.                                                                                                                              | Yes       |
| `docs/plan.canvas/` | Comments, open suggestions, diagrams and the sources of facts, made when there are any. Its `exports/` folder is ignored by git.                                           | Yes       |
| `writing-style.md`  | The rules that you agreed to for how the AI writes, made when there are any.                                                                                               | Yes       |
| `.doc-canvas/`      | Running state, snapshots, your settings and the documents you delete in the canvas. It is ignored by git.                                                                  | No        |
| `.canvas-engine/`   | What the canvas plugins share, such as copies of the files that you give the AI. Those go after about 30 days, unless something may still need them. It is ignored by git. | No        |
| `sources/`          | The files that you give the AI, when you choose to keep them in the project.                                                                                               | Yes       |

The Markdown is ordinary: callouts are GitHub alerts, toggles are `<details>`, and diagrams show as
images on GitHub. Anything the editor does not know is kept exactly as it was. Opening a file changes
nothing in it. When you edit a paragraph, its Markdown is written the usual way, so `__bold__` there becomes
`**bold**`. The rest of the file stays as it was.

Commit the document and its `.canvas` folder to keep a history, and push them to share the document with
its comments and suggestions.

## Good to know

- **It runs on Windows, and on Linux with a 64-bit Intel or AMD processor.** Both are tested on every change.
  There is no version for a Mac or for ARM Linux yet.
- **It needs Node 20.19 or later.** The canvas runs without it, but the small scripts that tell Claude Code about
  your comments need it.
- **Use a current browser on the same computer.** The tests use Chromium.
- **The canvas lasts as long as its Claude Code session.** When the session ends the page says so and keeps
  your text. The file has everything up to the last save.
- **One person edits at a time, with the AI.** To work with others, share the files through git, or send the
  review copy or a Word file.
- **Text has no color or size of its own.** The files are plain Markdown, which has no place for them, nor for the
  width of a table's columns. Headings, highlights and a [brand kit](#your-own-brand) set the look.
- **Tables have no merged cells.** Those in a table you paste come apart: the words stay in the first cell, the others are
  empty, and each number keeps its column.
- **A PDF comes from your browser's print dialog.** To have the open suggestions and comments in it, print the
  review copy instead.
- **A one-off run does not wait for comments.** `claude -p` ends with its answer, so a comment cannot wake
  it.
- **It opens Markdown files only.** They end in `.md` or `.markdown` and are inside the repo Claude Code was
  started in, and are saved as UTF-8 text. Any other file is left as it is, and the canvas says why.
- **The link is private to your computer.** The canvas answers only on `127.0.0.1`, to a link with a private
  token. doc-canvas sends nothing anywhere itself. Claude Code reads your documents as it
  does any other file you ask it to work on.

## When something is wrong

**The link does not open.** Each session has its own link, so an old one says it has expired, or that you
should open it from Claude Code. Ask there to open the document again and use the new link.

**The page is in a remote or cloud environment.** Forward the port, and if the page answers "Unknown host",
add the name you use to `DOC_CANVAS_ALLOWED_HOSTS`. If embedded pages stay empty, forward
`DOC_CANVAS_FRAME_PORT` too. Set these before you start Claude Code:

| Variable                   | Use                                                                      |
| -------------------------- | ------------------------------------------------------------------------ |
| `DOC_CANVAS_PORT`          | The port to try first, instead of 4417                                   |
| `DOC_CANVAS_ALLOWED_HOSTS` | Extra host names to answer to, separated by commas, for a forwarded port |
| `DOC_CANVAS_FRAME_PORT`    | A fixed port for embedded HTML pages, so you can forward it              |
| `DOC_CANVAS_FRAME_URL`     | The public address of that port, when forwarding changes it              |

**The address does not end in 4417.** Another canvas already uses that port, so this one took the next
free port. Both work.

**The page says that the file was moved or deleted.** That happened outside the canvas while the document was
open. What you write stays on the page and is not saved until you choose "Save it here again". If the file only
has a new name, open it from All files.

**The page says the document is not here.** Its file was renamed, moved or deleted. Pick it from
**All files**, or restore the file and open the link again.

**The page says the document cannot be opened, or is no longer UTF-8 text.** Older files can be saved in another
encoding, such as Latin-1. The canvas leaves such a file as it is, because saving it would lose its accented
letters. Ask in Claude Code to convert the file to UTF-8 without changing its words, and open the link again. If the
file changed while it was open, keep the page open: it saves what you wrote once the file is converted.

**The page says the canvas has stopped.** The Claude Code session has ended or restarted. If you typed since
then, keep the tab open: it holds that text, also when you go to the list of documents. A document that you open
meanwhile takes no typing until the canvas is back. Start Claude Code in the same repo again, and the page connects
and saves what you typed. If it does not, copy your text and ask in Claude Code to open the document.

**A comment says "Waiting for the AI" or "The AI is not listening now".** Open the AI menu at the top of the
page; it says why. Usually the AI is busy and will get to it. If comments never reach the AI, check that
`node --version` says 20.19 or later. If hooks are turned off in Claude Code,
comments cannot wake it: send any message there, or run `/doc-canvas:watch`.

**The page shows a conflict.** The file has git conflict markers. Choose Keep yours, Keep theirs or Keep both
for each one in the canvas. The file is not changed until you do.

**Claude Code says it has no doc-canvas tools.** Run `/mcp` in Claude Code and look for the `studio` server. If
it is missing, check that `claude plugin list` shows doc-canvas as enabled, and [install it](#install) if not. If it failed, check that
your computer is one the plugin [runs on](#good-to-know). Start Claude Code again after any change.

<!-- source-only -->

## Develop

```sh
pnpm install
pnpm build           # the canvas and the program, into dist/
pnpm check           # format, lint, types and unit tests
pnpm test:engine     # tests of the program from outside
pnpm test:e2e        # end-to-end tests in a browser
pnpm readme:shots    # retake every picture in this file
claude --plugin-dir .
```

Every change merged to `main` that passes its tests is published to the `release` branch, as the same files
that the tests ran on, without the parts of this file marked source-only. The program is in `engine/`, and
`pnpm build` needs [Rust](https://rustup.rs) to make it. [The program](docs/ENGINE.md) says what it is made of
and how it is tested. See also the [architecture](docs/ARCHITECTURE.md), the
[feature checklist](docs/PARITY.md) with the test behind each line, and the
[decisions log](docs/DECISIONS.md).

<!-- /source-only -->

## License

doc-canvas is under the [MIT license](LICENSE): you may use, change and share it, as long as the license text goes with it.
The open-source software that is built into it is named in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt),
with the license of each part.
