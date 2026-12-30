---
description: A short request with the material in the repo becomes a whole draft, without a round of questions.
expected_outcome: Claude finds the notes and the data, writes every section of the memo in one turn from them, comments on what is missing, and gives the canvas link.
tags: [smoke]
max_turns: 40
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__open_doc
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__search_docs
  - mcp__plugin_doc-canvas_studio__write_section
  - mcp__plugin_doc-canvas_studio__propose_edit
  - mcp__plugin_doc-canvas_studio__add_block
  - mcp__plugin_doc-canvas_studio__draw
  - mcp__plugin_doc-canvas_studio__look
  - mcp__plugin_doc-canvas_studio__cite
  - mcp__plugin_doc-canvas_studio__comment
---

Write the board a memo about the late trains in March, in docs/late-trains.md, and open it in the canvas.
