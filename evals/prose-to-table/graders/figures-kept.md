---
type: llm
focus: mock_calls
---

Look at the propose_edit or add_block call that adds the table.

PASS if the table has one row (or column) each for Free, Team and Enterprise and keeps every fact from the paragraph: price (nothing, $12, $40 per seat), seats (up to 3, up to 50, no limit), history (30 days, 1 year, unlimited), support (community only, email with one business day response, named contact with four hour response), and SSO and audit logs on Enterprise only. It is fine if the original paragraph is replaced or kept with the table added after it.

FAIL if any of these facts is missing or changed, if a fact is invented, or if no table is proposed.
