#!/usr/bin/env bash
# Writes the made-up notes on four couriers, one file each.
set -euo pipefail
mkdir -p notes
note() { printf '# %s\n\n- Price per parcel: %s\n- On time in the last quarter: %s\n- Lost parcels: %s\n- %s\n' "$2" "$3" "$4" "$5" "$6" > "notes/$1.md"; }
note alder 'Alder Post' '4.10' '91%' '0.4%' 'Collects once a day, at 16:00'
note birch 'Birch Couriers' '5.60' '98%' '0.1%' 'Collects twice a day'
note cedar 'Cedar Freight' '3.70' '84%' '0.9%' 'No evening delivery'
note dogwood 'Dogwood Express' '6.20' '97%' '0.1%' 'Refunds late parcels in full'
