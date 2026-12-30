---
description: A diagram request is drawn with draw and checked with look.
expected_outcome: Claude reads the doc, draws the checkout flow after the Flow section, then looks at the rendered block before reporting.
tags: [full]
max_turns: 25
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__draw
  - mcp__plugin_doc-canvas_studio__look
  - mcp__plugin_doc-canvas_studio__edit_drawing
---

In docs/checkout-prd.md, add a diagram of the new checkout flow under the Flow section: cart, details, confirmation, with a failed card check looping back to details.
