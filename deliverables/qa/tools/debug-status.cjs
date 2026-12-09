const fs = require('fs');
const data = fs.readFileSync('C:/Users/88/AppData/Local/Temp/dsh-fA4uR7/qa-status.txt', 'utf8');
const lines = data.split(/\r?\n/);
console.log(`Lines: ${lines.length}`);
for (let i=0;i<lines.length;i++) { const l=lines[i]; if(!l) continue; console.log(`${i}: ${l}`); }
