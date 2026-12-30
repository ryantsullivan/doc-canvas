#!/usr/bin/env bash
# Writes the doc as this case's read_doc mock shows it after the Rollout reorganisation: the pilot
# cohort sentence is now the second paragraph of Rollout (b11), after the roll-back sentence (b10).
set -euo pipefail
mkdir -p docs
cat > docs/checkout-prd.md <<'MD'
# Checkout redesign

Checkout loses 2.4% of carts at the payment step, more than any other step. This document proposes a shorter flow that keeps the address and payment on one page.

## Problem

Today a buyer goes through four pages: cart, address, payment and confirmation. Each page load costs about 1.2 seconds on mobile.

## Goals

- Cut payment-step drop-off from 2.4% to 1.5%.
- Keep the median checkout time under 40 seconds.

## Flow

The new flow has three steps: cart, details (address and payment together) and confirmation.

## Rollout

We will roll back if drop-off rises above 2.6% during any phase.

We start with a pilot cohort of 200 accounts for two weeks, and then, once that has gone well and nothing unexpected has come up along the way, we go on to 10% of traffic, and after that to everyone.

## Open questions

- Do we keep guest checkout on the same page?
MD
