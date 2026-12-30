#!/usr/bin/env bash
# A plain repo README with one typo and no doc-canvas files.
set -euo pipefail
cat > README.md <<'MD'
# tiny-queue

A small in-memory job queue for Node.

## Install

```sh
pnpm isntall tiny-queue
```

## Use

```js
import { Queue } from 'tiny-queue';
const q = new Queue({ concurrency: 2 });
q.add(async () => fetchReport());
```
MD
