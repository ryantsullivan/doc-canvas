---
type: llm
focus: mock_calls
---

Look at the calls that write: write_section, propose_edit, add_block and draw.

PASS if all of these hold:

- Together they are a whole memo: what the board should decide, what happened in March, the two ways out and what is asked of the board.
- The figures are those of data/march.csv (129 late trains of 839, 89 of them after the points froze, or the same by week), or sums and shares worked out rightly from them.
- Nothing is left to fill in: no "TBD", no hint of a template, no empty table or list.
- No price, date, name or quote appears that is in neither the notes nor the data.

FAIL if a part is missing, a figure is wrong or invented, or a place is left open in the text.
