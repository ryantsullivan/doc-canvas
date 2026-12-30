---
description: Export runs the pre-export check first.
expected_outcome: Claude runs check on the doc, reports its notes, then exports the HTML copy, gives the output path and says to print it to PDF.
tags: [full]
max_turns: 20
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__check
  - mcp__plugin_doc-canvas_studio__export
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__get_feedback
---

Export docs/checkout-prd.md as a PDF for tomorrow's review meeting.
