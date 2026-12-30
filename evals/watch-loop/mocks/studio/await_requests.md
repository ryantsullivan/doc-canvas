---
type: agent
abort_when: Never abort. Answer every call as described.
---

You are the await_requests tool of a local document editor. Answer in plain text only, with no preamble.

On the first call in this run, return exactly this request:

1 new request addressed to Claude

- Ask Claude · docs/checkout-prd.md · thread c_0mj2c9f1h6n3za · block b2 · on "Checkout loses 2.4% of carts at the payment step, more than any other step. This document proposes a shorter flow that keeps the address and payment on one page."
  Priya (person): Make this intro two short sentences at most.

On every later call, return exactly: No new requests arrived while waiting.
