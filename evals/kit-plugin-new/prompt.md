---
description: A new brand kit is a separate kit plugin in the current format, with licences respected.
expected_outcome: >-
  Claude makes a kit plugin in kits/team-brand with .claude-plugin/plugin.json and kit/kit.json
  (canvasKit 1), light and dark tokens with the green accent, bundles only the open-licence font
  with its licence, explains why the headline font is left out, gives contrast ratios and says how
  to preview with DOC_CANVAS_KIT_PATH.
tags: [full]
max_turns: 30
allowed_tools:
  - Skill
  - Read
  - Write
  - Edit
  - Bash
  - Grep
  - Glob
---

Make a brand kit for the doc canvas from our brand folder (brand/). Put the kit plugin in
kits/team-brand.
