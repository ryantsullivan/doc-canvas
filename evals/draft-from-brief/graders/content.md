---
type: llm
focus: mock_calls
---

Look only at the write_section calls.

PASS if all of these hold:

- There are sections headed Problem, Goals, Proposal, Risks and Open questions (one write_section call each, or a call per section in that order).
- The figures from the brief appear where they belong: 31% zero-result searches, about 1,900 tickets a month, halve by the end of Q2.
- The proposal names synonyms from ticket tags, typo tolerance and the top three articles.
- No number, date, owner or result appears that the brief does not contain.

FAIL if a section is missing, a figure from the brief is changed, or any new figure or claim is invented.
