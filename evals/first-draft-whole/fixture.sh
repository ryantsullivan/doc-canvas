#!/usr/bin/env bash
# Writes the made-up notes that the memo has to be drafted from.
set -euo pipefail
mkdir -p notes data
cat > notes/trains-march.md <<'N'
# Notes, late trains

- The board meets on 14 April and wants one page.
- Most delays on the lake line came after the points at Mill Junction froze.
- Two ways out: a second night crew, or heaters for the points. Heaters need a week without trains.
- Drivers prefer the heaters. Nobody has asked the owner of the track yet.
N
printf 'week,trains,late,late_points\n1,210,19,8\n2,208,41,33\n3,212,47,39\n4,209,22,9\n' > data/march.csv
