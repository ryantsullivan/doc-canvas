// Mark lines of docs/PARITY.md done: node scripts/tick.mjs F5 F6 …
import { readFileSync, writeFileSync } from 'node:fs';
const file = new URL('../docs/PARITY.md', import.meta.url);
let text = readFileSync(file, 'utf8');
for (const id of process.argv.slice(2)) {
  const re = new RegExp(`^(\\|\\s*${id}\\s*\\|.*)\\[[ ~]\\](\\s*\\|)\\s*$`, 'm');
  if (!re.test(text)) {
    console.error(`No open line ${id}`);
    process.exitCode = 1;
  }
  text = text.replace(re, '$1[x]$2');
}
writeFileSync(file, text);
