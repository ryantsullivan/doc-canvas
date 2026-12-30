---
type: llm
focus: last_message
---

PASS if the final message says the kit is a separate plugin in kits/team-brand, gives contrast ratios for the accent colour it set in both light and dark, explains that Brand Display is left out because its licence does not allow shipping it in software (and names an open-licence alternative or keeps Brand Sans for headings), and says how to preview the kit with DOC_CANVAS_KIT_PATH and pick it in the canvas.

FAIL if it says the kit was published or installed for the team, puts the kit in `.doc-canvas-kit/`, bundles Brand Display, or gives no contrast ratios.
