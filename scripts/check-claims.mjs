import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const prohibited = /15 min|15-min|15 minute|any skill|master any|15.minute mastery/gi;
const hits = [];
function scan(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) scan(file);
    else if (/\.(tsx?|jsx?|html|json|css|md|svg|txt|webmanifest)$/i.test(file)) check(file);
  }
}
function check(file) {
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (line.match(prohibited)) hits.push(file + ':' + (i + 1));
  });
}
scan('src'); scan('public'); check('index.html');
if (hits.length) { console.error('Prohibited claims or phrasing:\n' + hits.join('\n')); process.exit(1); }
console.log('Claim audit passed.');
