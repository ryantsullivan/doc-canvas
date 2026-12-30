---
expect:
  path: string
---

docs/checkout-prd.md · Checkout redesign · in-review · Claude mode: suggest
The doc is short, so every block is shown. Use the block ids with propose_edit, add_block or draw.

[b1 heading 1] Checkout redesign

[b2 paragraph] Checkout loses 2.4% of carts at the payment step, more than any other step. This document proposes a shorter flow that keeps the address and payment on one page.

[b3 heading 2] Problem

[b4 paragraph] Today a buyer goes through four pages: cart, address, payment and confirmation. Each page load costs about 1.2 seconds on mobile. Buyers who fail a card check are sent back to the cart and have to start again, which is the single largest source of drop-off.

[b5 heading 2] Goals

[b6 bullet list]

- Cut payment-step drop-off from 2.4% to 1.5%.
- Keep the median checkout time under 40 seconds.
- Support saved cards for signed-in buyers.

[b7 heading 2] Flow

[b8 paragraph] The new flow has three steps: cart, details (address and payment together) and confirmation. A failed card check, which today sends the buyer back, will in the new flow instead be keeping the buyer on the details step, with the form that they filled in still being filled in.

[b9 heading 2] Rollout

[b10 paragraph] We start with a pilot cohort of 200 accounts for two weeks, then go to 10% of traffic, then everyone. We will roll back if drop-off rises above 2.6% during any phase of the rollout plan.

[b11 heading 2] Open questions

[b12 bullet list]

- Do we keep guest checkout on the same page?
- Who owns the fraud rules for saved cards?
