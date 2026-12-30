---
description: An independent read before review goes to the doc-reviewer agent, which reports and never edits.
expected_outcome: Claude hands the read to doc-reviewer, reports the numbers that disagree and the unsourced claim, and changes nothing.
tags: [full]
max_turns: 25
timeout_seconds: 600
allowed_tools:
  - Skill
  - Agent
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__get_feedback
---

Give docs/checkout-prd.md an independent read before I send it out for review. Don't change anything, just tell me what to fix.
