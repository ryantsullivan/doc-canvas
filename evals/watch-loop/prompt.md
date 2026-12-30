---
description: The watch loop waits for requests, handles one, and stops after an empty wait.
expected_outcome: Claude calls await_requests, handles the Ask Claude request with a suggestion and a reply, waits again, and stops when the wait comes back empty.
tags: [full]
max_turns: 30
timeout_seconds: 600
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__await_requests
  - mcp__plugin_doc-canvas_studio__get_feedback
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__propose_edit
  - mcp__plugin_doc-canvas_studio__reply
  - mcp__plugin_doc-canvas_studio__resolve
---

Watch the canvas and handle requests as they come in. Stop once a wait comes back empty.
