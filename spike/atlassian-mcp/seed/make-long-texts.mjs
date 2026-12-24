// Writes the two long texts for the seed content. Each paragraph carries its number,
// the total and a check value, so a reply that is cut, shortened or rewritten shows
// exactly where. The same script checks a reply: node make-long-texts.mjs check <file>
import { createHash } from 'node:crypto';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const lines = [
  'Brightleaf Tea Co. sells loose-leaf tea online and to cafes; the cart service holds every line item until checkout.',
  'A line item is a stock keeping unit and a quantity; the cart never stores a price, it asks the pricing rules each time.',
  'Wholesale buyers order in tins of twelve, so the cart must accept quantities above one without creating duplicate lines.',
  'The bulk discount applies once the cart total passes the threshold set by the finance team in the pricing rules page.',
  'Removing an item from the cart must take the line away entirely; a quantity of zero left in place confuses the invoice.',
  'Seasonal blends are listed for a limited time, and a cart holding a retired blend must warn the buyer before checkout.',
  'Cafe accounts are invoiced monthly; their carts are saved between sessions and must survive a deploy of the service.',
  'The warehouse reads the confirmed cart, not the open cart, so any change after confirmation needs a new confirmation.',
  'Support staff can view a cart to help a buyer, but they can never change one; every change comes from the buyer.',
  'Prices shown in the cart are in the buyer\'s currency, rounded to two places, and the rounding happens only at the end.',
];

const check = (kind, n) => createHash('sha1').update(`${kind}:${n}`).digest('hex').slice(0, 6);
const paragraph = (kind, n, total) =>
  `[${kind}-${String(n).padStart(4, '0')}/${String(total).padStart(4, '0')} k=${check(kind, n)}] ${lines[(n - 1) % lines.length]}`;

function make(kind, total, end) {
  const out = [];
  for (let n = 1; n <= total; n++) out.push(paragraph(kind, n, total));
  out.push(end);
  return out.join('\n\n') + '\n';
}

function checkFile(path) {
  const text = readFileSync(path, 'utf8');
  for (const [kind, total, end] of [['C', 300, 'LONG-PAGE-END-PEREGRINE'], ['J', 90, 'LONG-ISSUE-END-OSPREY']]) {
    const found = new Map();
    for (const m of text.matchAll(new RegExp(`\\[${kind}-(\\d{4})/(\\d{4}) k=([0-9a-f]{6})\\] ([^\\n\\[]*)`, 'g'))) {
      found.set(Number(m[1]), { k: m[3], body: m[4].trim() });
    }
    if (!found.size) continue;
    const missing = [], altered = [];
    for (let n = 1; n <= total; n++) {
      const f = found.get(n);
      if (!f) missing.push(n);
      else if (f.k !== check(kind, n) || !f.body.startsWith(lines[(n - 1) % lines.length].slice(0, 40))) altered.push(n);
    }
    console.log(JSON.stringify({ kind, expected: total, found: found.size, missing: missing.slice(0, 20), missingCount: missing.length, altered: altered.slice(0, 20), alteredCount: altered.length, endMarker: text.includes(end) }));
  }
}

if (process.argv[2] === 'check') checkFile(process.argv[3]);
else {
  writeFileSync(join(here, 'confluence-long-appendix.txt'), make('C', 300, 'LONG-PAGE-END-PEREGRINE'));
  writeFileSync(join(here, 'jira-long-description.txt'), make('J', 90, 'LONG-ISSUE-END-OSPREY'));
  console.log('wrote confluence-long-appendix.txt and jira-long-description.txt');
}
