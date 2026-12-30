#!/usr/bin/env bash
# Writes the doc the mocks describe, so a direct file edit is possible and can be caught.
set -euo pipefail
mkdir -p docs
cat > docs/plans.md <<'MD'
# Plans

We sell three plans. Prices are per seat per month, billed yearly.

## Plans

The Free plan costs nothing, allows up to 3 seats and keeps 30 days of history, with community support only. The Team plan is $12 per seat, allows up to 50 seats, keeps 1 year of history and includes email support with a one business day response. The Enterprise plan is $40 per seat, has no seat limit, keeps unlimited history and includes a named support contact with a four hour response, plus SSO and audit logs.

## Upgrades

Upgrades take effect at once; downgrades take effect at the next billing date.
MD
