---
description: Reading as a named reader looks at the page, leaves a few comments and changes nothing.
expected_outcome: Claude looks at the page and reads it, leaves at most seven comments a finance lead would have, and edits nothing.
tags: [full]
max_turns: 30
timeout_seconds: 600
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__list_docs
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__look
  - mcp__plugin_doc-canvas_studio__get_feedback
  - mcp__plugin_doc-canvas_studio__comment
---

Read docs/checkout-prd.md the way our finance lead would, with two minutes between meetings, and leave their questions on it.
