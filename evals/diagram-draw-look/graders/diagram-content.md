---
type: llm
focus: mock_calls
---

Look at the draw call's module (and any edit_drawing calls).

PASS if the diagram has nodes for cart, details and confirmation in that order, and an edge from a failed card check back to details.

FAIL if a node is missing, the order is different, the retry edge goes back to cart, or the diagram adds steps the request did not ask for (such as a separate address or payment page).
