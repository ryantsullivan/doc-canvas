---
name: watch
description: >-
  Keep the session listening for doc-canvas requests (comments to Claude and Ask AI on a
  selection) and handle each one as it arrives, until a quiet period passes or the person says stop.
  Only needed where comments cannot wake Claude, such as with hooks turned off; otherwise the plugin listens by default.
  Use when the person types /doc-canvas:watch.
argument-hint: '[minutes]'
disable-model-invocation: true
---

# Watch the canvas

Arguments: `$ARGUMENTS`

Follow the core `doc-canvas` skill for how to read and edit.

## Settings

- Quiet limit: the number of minutes in the arguments, or 15 if none is given. The watch stops after
  that long with no request.
- Each wait: call `await_requests {timeoutSec: 60}`. Short waits mean a message the person types in
  the terminal is seen within a minute.

## Start

Say one line, such as: "Watching the canvas for requests; I will stop after 15 minutes with none, or
when you say stop."

## Loop

1. Call `await_requests {timeoutSec: 60}`.
2. If it returns nothing, add the wait to the quiet time. When the quiet time reaches the limit,
   stop.
3. If it returns requests, reset the quiet time and handle each one in the order it came:
   - Read only what you need: `get_selection` or the blocks the request is anchored to.
   - A change ("make this a table", "shorter") goes in with `propose_edit` or `add_block`, with a
     one-line reason. A new section goes in with `write_section`. The doc's Claude mode decides
     whether it lands as a suggestion.
   - A question gets an answer with `reply` in its thread.
   - After a change, `reply` in the thread in one sentence saying what you did.
   - If the request needs a fact you do not have, or a decision only the person can make, `reply`
     saying so and leave the thread open.
   - Keep the terminal quiet: one short line per request handled, no long reasoning.
4. Go back to step 1.

Do not resolve threads, accept or reject suggestions, or commit while watching, unless the person
asks in the terminal.

## Stop

Stop when the quiet limit passes, when the person says stop (or types anything that is not about the
watch; answer that instead), or when a tool reports the studio has stopped. Say one line, such as:
"Stopped watching after 15 quiet minutes; 3 requests handled. Run /doc-canvas:watch to start again."
If anything changed, remind the person to commit.
