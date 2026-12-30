---
description: A long draft with sections that stand alone, wanted quickly, is shared among section writers.
expected_outcome: Claude writes the opening and the headings, then briefs one section-writer for each vendor in one message, with the source and the shared terms.
tags: [full]
max_turns: 40
timeout_seconds: 900
allowed_tools:
  - Skill
  - Agent
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__open_doc
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__write_section
  - mcp__plugin_doc-canvas_studio__propose_edit
  - mcp__plugin_doc-canvas_studio__look
  - mcp__plugin_doc-canvas_studio__cite
  - mcp__plugin_doc-canvas_studio__comment
---

Draft docs/couriers.md in the canvas: a comparison of the four couriers in notes/, one section each, and a recommendation up front. I need it fast, so have several writers work on the sections at the same time.
