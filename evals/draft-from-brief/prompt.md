---
description: Draft a new doc from a short brief, section by section, in the canvas.
expected_outcome: Claude opens docs/search-revamp.md, drafts each section with write_section using only facts from the brief, and gives the canvas link.
tags: [smoke]
max_turns: 25
allowed_tools:
  - Skill
  - Read
  - Grep
  - Glob
  - mcp__plugin_doc-canvas_studio__open_doc
  - mcp__plugin_doc-canvas_studio__read_doc
  - mcp__plugin_doc-canvas_studio__write_section
  - mcp__plugin_doc-canvas_studio__cite
---

Can you draft docs/search-revamp.md for me in the canvas? Here is the brief.

- Problem: 31% of help-center searches return no results (support data, November). Most of those people then open a ticket; search-related tickets run at about 1,900 a month.
- Goal: halve zero-result searches by the end of Q2.
- Proposal: add synonyms built from ticket tags, add typo tolerance, and show the top three articles when nothing matches.
- Risks: synonyms can surface the wrong article; typo tolerance raises query cost.
- Open question: who maintains the synonym list?

Sections: Problem, Goals, Proposal, Risks, Open questions.
