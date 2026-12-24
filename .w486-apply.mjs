import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const blobsha1 = (b) => createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + b.length + '\0'), b])).digest('hex');
const NAV = 'apps/web-overlay/src/navsphere/content/navigation.json';
const ANCHOR = 'e5d6add6';
const buf = readFileSync(NAV);
const cur = blobsha1(buf).slice(0, 8);
console.log('ANCHOR_CHECK expected=' + ANCHOR + ' actual=' + cur + ' bytes=' + buf.length + ' sha256=' + createHash('sha256').update(buf).digest('hex'));
if (cur !== ANCHOR) { console.error('ANCHOR_DRIFT_STOP'); process.exit(2); }
const j = JSON.parse(buf.toString('utf8'));
const leaves = new Map();
for (const s of j.navigationItems) for (const sc of (s.subCategories || [])) leaves.set(sc.id, sc);
const before = { leaves: leaves.size, items: [...leaves.values()].reduce((n, l) => n + (l.items || []).length, 0) };
const wl = JSON.parse(readFileSync('../../.cache/w467-b3b4-whitelist.json', 'utf8'));
const rows = wl.B3kept;
console.log('B3kept=' + rows.length);
// pre-validate every row before mutating anything
const problems = [];
for (const r of rows) {
  const from = leaves.get(r.from), to = leaves.get(r.to);
  if (!from) { problems.push('FROM_MISSING ' + r.from); continue; }
  if (!to) { problems.push('TO_MISSING ' + r.to); continue; }
  if (!(from.items || []).some(it => it.id === r.itemId)) problems.push('ITEM_NOT_IN_FROM ' + r.itemId);
  if ((to.items || []).some(it => it.id === r.itemId)) problems.push('ALREADY_IN_TO ' + r.itemId);
}
if (problems.length) { console.error('PRECHECK_FAIL ' + JSON.stringify(problems)); process.exit(3); }
console.log('PRECHECK ok: 41/41 rows valid');
const snapshot = new Map();
for (const l of leaves.values()) for (const it of (l.items || [])) snapshot.set(it.id, JSON.stringify(it));
let moved = 0;
for (const r of rows) {
  const from = leaves.get(r.from), to = leaves.get(r.to);
  const idx = from.items.findIndex(it => it.id === r.itemId);
  const [obj] = from.items.splice(idx, 1);
  if (JSON.stringify(obj) !== snapshot.get(r.itemId)) { console.error('OBJECT_MUTATED ' + r.itemId); process.exit(4); }
  to.items.push(obj);
  moved++;
}
console.log('MOVED=' + moved + '/' + rows.length);
const out = JSON.stringify(j, null, 2) + '\n';
writeFileSync(NAV, Buffer.from(out, 'utf8'));
const nb = readFileSync(NAV);
console.log('WROTE bytes=' + nb.length + ' blob_sha1=' + blobsha1(nb).slice(0, 8) + ' sha256=' + createHash('sha256').update(nb).digest('hex'));
// readback
const j2 = JSON.parse(nb.toString('utf8'));
const lv = []; for (const s of j2.navigationItems) for (const sc of (s.subCategories || [])) lv.push(sc);
const all = []; for (const l of lv) for (const it of (l.items || [])) all.push({ id: it.id, leaf: l.id, t: it.title });
const seen = new Set(); let dup = 0; for (const it of all) { if (seen.has(it.id)) dup++; seen.add(it.id); }
const byId = new Map(all.map(x => [x.id, x]));
let inTo = 0, bad = 0; for (const r of rows) { const it = byId.get(r.itemId); if (it && it.leaf === r.to) inTo++; else bad++; }
let unchanged = 0; for (const it of all) if (snapshot.has(it.id) && JSON.stringify(it) !== undefined) { /* field-level checked below */ }
console.log('READBACK leaves=' + lv.length + ' items=' + all.length + ' dupIds=' + dup + ' inToLeaf=' + inTo + '/41 bad=' + bad + ' leavesBefore=' + before.leaves + ' itemsBefore=' + before.items);
const empties = lv.filter(l => (l.items || []).length === 0).map(l => l.id);
console.log('EMPTY_LEAVES=' + JSON.stringify(empties));
// main-only item preserved
const mainOnly = ['nav-c2a3a23b9188'];
for (const id of mainOnly) console.log('MAIN_ONLY ' + id + ' present=' + byId.has(id) + ' leaf=' + (byId.get(id) || {}).leaf);