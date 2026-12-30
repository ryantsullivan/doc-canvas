#!/usr/bin/env bash
# A repo with a brand folder: one open-licence font, one commercial font and the brand colours.
set -euo pipefail
mkdir -p brand/fonts/brand-sans brand/fonts/brand-display docs
printf 'wOF2 stand-in for a variable font\n' > brand/fonts/brand-sans/BrandSans-Variable.woff2
cat > brand/fonts/brand-sans/OFL.txt <<'TXT'
Copyright 2024 The Brand Sans Project Authors.
This Font Software is licensed under the SIL Open Font License, Version 1.1.
TXT
printf 'wOF2 stand-in\n' > brand/fonts/brand-display/BrandDisplay-Bold.woff2
cat > brand/fonts/brand-display/LICENSE.txt <<'TXT'
Brand Display desktop licence. Licensed per desktop seat for use in documents made by the
licensee. Embedding in or distributing with software, apps or websites is not permitted.
TXT
cat > brand/README.md <<'MD'
# Brand basics

- Primary colour: deep green #0b5d4b. Hover: #084a3c.
- Body and UI type: Brand Sans (variable, 100 to 900).
- Headlines: Brand Display Bold.
- Corners: 6px.
MD
cat > docs/roadmap.md <<'MD'
# Roadmap

Next quarter we focus on search.
MD
