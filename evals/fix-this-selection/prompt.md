---
description: A deictic "fix this" request resolved through the canvas selection.
expected_outcome: Claude calls get_selection, then proposes a clearer version of the selected sentence only.
tags: [full]
max_turns: 20
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__get_selection
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__propose_edit
---

I'm in docs/checkout-prd.md in the canvas. Fix this, it reads badly.
