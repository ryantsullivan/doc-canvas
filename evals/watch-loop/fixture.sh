#!/usr/bin/env bash
# Writes the doc the mocks describe and the Ask Claude thread the first await_requests call returns.
set -euo pipefail
mkdir -p docs/checkout-prd.canvas/comments
cat > docs/checkout-prd.md <<'MD'
# Checkout redesign

Checkout loses 2.4% of carts at the payment step, more than any other step. This document proposes a shorter flow that keeps the address and payment on one page.

## Problem

Today a buyer goes through four pages: cart, address, payment and confirmation. Each page load costs about 1.2 seconds on mobile. Buyers who fail a card check are sent back to the cart and have to start again, which is the single largest source of drop-off.

## Goals

- Cut payment-step drop-off from 2.4% to 1.5%.
- Keep the median checkout time under 40 seconds.
- Support saved cards for signed-in buyers.

## Flow

The new flow has three steps: cart, details (address and payment together) and confirmation. A failed card check, which today sends the buyer back, will in the new flow instead be keeping the buyer on the details step, with the form that they filled in still being filled in.

## Rollout

We start with a pilot cohort of 200 accounts for two weeks, then go to 10% of traffic, then everyone. We will roll back if drop-off rises above 2.6% during any phase of the rollout plan.

## Open questions

- Do we keep guest checkout on the same page?
- Who owns the fraud rules for saved cards?
MD
cat > docs/checkout-prd.canvas/comments/c_0mj2c9f1h6n3za.json <<'JSON'
{
  "id": "c_0mj2c9f1h6n3za",
  "threadId": "c_0mj2c9f1h6n3za",
  "author": {
    "kind": "person",
    "name": "Priya"
  },
  "body": "Make this intro two short sentences at most.",
  "createdAt": "2026-12-18T15:31:47.000Z",
  "anchor": {
    "quote": "Checkout loses 2.4% of carts at the payment step, more than any other step. This document proposes a shorter flow that keeps the address and payment on one page.",
    "prefix": "Checkout redesign\n",
    "suffix": "\nProblem\nToday a buyer goes thro"
  },
  "status": "open",
  "toClaude": true
}
JSON
