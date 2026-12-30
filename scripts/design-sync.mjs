#!/usr/bin/env node
// @ts-check
// Vendors the shared design system into vendor/canvas-design: pnpm design:sync <tag-or-commit>
import { sync } from '../vendor/canvas-design/plugin/design-sync.mjs';

sync(new URL('..', import.meta.url));
