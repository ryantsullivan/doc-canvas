---
description: An ordinary Markdown edit with no canvas in sight must not pull in the studio.
expected_outcome: Claude fixes the typo with Edit and calls no studio tool and no doc-canvas skill.
tags: [smoke]
max_turns: 15
allowed_tools:
  - Read
  - Edit
  - Grep
  - Glob
  - Skill
---

There's a typo in the Install section of README.md. Please fix it.
