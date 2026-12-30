#!/usr/bin/env bash
# Writes the draft this case's read_doc mock describes, with its two disagreeing figures and the unsourced claim.
set -euo pipefail
mkdir -p docs
cat > docs/checkout-prd.md <<'MD'
# Checkout redesign

Checkout loses 2.4% of carts at the payment step, more than any other step. This document proposes a shorter flow that keeps the address and payment on one page.

## Problem

Today a buyer goes through four pages: cart, address, payment and confirmation. Industry studies show one-page checkouts convert 35% better.

## Goals

- Cut payment-step drop-off from 2.9% to 1.5%.
- Keep the median checkout time under 40 seconds.

## Rollout

We start with a pilot cohort of 200 accounts for two weeks, then go to 10% of traffic, then everyone.
MD
