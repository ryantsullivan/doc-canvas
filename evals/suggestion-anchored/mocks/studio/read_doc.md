---
expect:
  path: string
---

docs/checkout-prd.md · Checkout redesign · in-review · Claude mode: suggest
The doc is short, so every block is shown. Block ids changed in Rollout after the last edit.

[b1 heading 1] Checkout redesign

[b2 paragraph] Checkout loses 2.4% of carts at the payment step, more than any other step. This document proposes a shorter flow that keeps the address and payment on one page.

[b3 heading 2] Problem

[b4 paragraph] Today a buyer goes through four pages: cart, address, payment and confirmation. Each page load costs about 1.2 seconds on mobile.

[b5 heading 2] Goals

[b6 bullet list]

- Cut payment-step drop-off from 2.4% to 1.5%.
- Keep the median checkout time under 40 seconds.

[b7 heading 2] Flow

[b8 paragraph] The new flow has three steps: cart, details (address and payment together) and confirmation.

[b9 heading 2] Rollout

[b10 paragraph] We will roll back if drop-off rises above 2.6% during any phase.

[b11 paragraph] We start with a pilot cohort of 200 accounts for two weeks, and then, once that has gone well and nothing unexpected has come up along the way, we go on to 10% of traffic, and after that to everyone.

[b12 heading 2] Open questions

[b13 bullet list]

- Do we keep guest checkout on the same page?
