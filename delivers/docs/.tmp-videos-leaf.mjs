import fs from 'node:fs';
const text = fs.readFileSync('apps/web-overlay/src/navsphere/content/videos.json','utf8').replace(/^\uFEFF/, '');
const json = JSON.parse(text);
function countLeaf(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  if (typeof obj.href === 'string') return 1;
  let sum = 0;
  for (const v of Object.values(obj)) {
    if (Array.isArray(v)) sum += v.reduce((c,i)=>c+countLeaf(i),0);
    else if (typeof v==='object') sum += countLeaf(v);
  }
  return sum;
}
console.log(JSON.stringify({leafCount: countLeaf(json), topLevel: json.navigationItems?.length, subCats: json.navigationItems?.filter(c=>c.subCategories).length}, null, 1));
