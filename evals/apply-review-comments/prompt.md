---
description: Work through six review comments on an open doc with suggestions and replies.
expected_outcome: Claude reads the feedback, proposes one suggestion per comment with a reason, replies in each thread, and never edits the .md file directly.
tags: [smoke]
max_turns: 30
timeout_seconds: 600
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__get_feedback
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__propose_edit
  - mcp__plugin_doc-canvas_studio__reply
  - mcp__plugin_doc-canvas_studio__resolve
---

The review comments on docs/checkout-prd.md are in. Please work through all of them.
