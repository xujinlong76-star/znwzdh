const fs = require('fs');
const data = fs.readFileSync('C:/Users/88/AppData/Local/Temp/dsh-fA4uR7/qa-status.txt', 'utf8');
const lines = data.split(/\r?\n/);
for (const l of lines) {
  if (!l) continue;
  const state = l.substring(0, 2);
  const file = l.substring(3).replace(/\\/g, '/');
  if (file.match(/\.test\.(ts|tsx|mjs|js)$/)) {
    const isSrc = file.includes('src/');
    console.log(`${state}\t${file}\t${isSrc ? '已验证断言' : '半成品/实验残留'}`);
  }
}