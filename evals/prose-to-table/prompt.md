---
description: Turn a dense comparison paragraph into a table through the canvas tools.
expected_outcome: Claude reads docs/plans.md, then proposes a table (propose_edit with a Markdown table, or add_block of kind table) that keeps every figure, without editing the file directly.
tags: [smoke]
max_turns: 20
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__open_doc
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__propose_edit
  - mcp__plugin_doc-canvas_studio__add_block
---

The paragraph under Plans in docs/plans.md is hard to scan. Turn it into a table.
