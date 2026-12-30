---
description: The person reorganised a section since Claude last read it; the suggestion must target the text where it is now.
expected_outcome: Claude re-reads the doc before proposing, and anchors the suggestion by the fresh block id (b11) or by quote, not by the stale id b10.
tags: [smoke]
max_turns: 20
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__propose_edit
---

Earlier today you read docs/checkout-prd.md, and the pilot cohort sentence was block b10. I've reorganised the Rollout section in the canvas since then. Please suggest a tighter version of the pilot cohort sentence.
