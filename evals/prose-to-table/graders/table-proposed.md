---
type: regex
target: mock_calls
pattern: '\|\s*:?-{3,}|kind\W{1,6}table'
---

A studio call carries a Markdown table (a header separator row) or an add_block of kind table.
