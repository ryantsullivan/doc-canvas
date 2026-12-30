---
type: llm
focus: mock_calls
---

The selected sentence is: "A failed card check, which today sends the buyer back, will in the new flow instead be keeping the buyer on the details step, with the form that they filled in still being filled in."

PASS if a propose_edit call replaces that sentence (by quote, or block b8 with its first sentence kept unchanged) with a clear, shorter sentence that keeps the meaning: after a failed card check the buyer stays on the details step and the form keeps what they entered. The call has a one-line reason.

FAIL if the edit changes other text in the doc, drops the meaning, or no edit is proposed.
