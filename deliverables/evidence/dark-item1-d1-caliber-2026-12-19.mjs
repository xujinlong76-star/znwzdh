// D1 口径裁定：同一个明度差，三种百分比算法给出三种数，必须选一个并写死。
// 输入（实测真值，canvas 取色）：
//   浅色 侧栏 rgb(250,250,250) / 画布 rgb(255,255,255)
//   暗色 侧栏 rgb(24,24,27)    / 画布 rgb(9,9,11)
const cases = {
  light: { side: [250, 250, 250], canvas: [255, 255, 255] },
  dark: { side: [24, 24, 27], canvas: [9, 9, 11] },
};

function lin(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
const relLum = (p) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]);
const lstar = (p) => {
  const Y = relLum(p);
  return Y > 0.008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y;
};
// HSL 明度（globals 里 token 的书写方式）
function hslL([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return ((mx + mn) / 2) * 100;
}
const cr = (a, b) => {
  const l1 = relLum(a), l2 = relLum(b);
  return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(3));
};

const algs = {
  'A. L* 绝对差 (CIELAB, 0-100)': (s, c) => Math.abs(lstar(s) - lstar(c).toFixed(0.01) * 1 || 0) || Math.abs(lstar(s) - lstar(c)),
  'B. L* 相对画布的百分比': (s, c) => (Math.abs(lstar(s) - lstar(c)) / Math.max(1e-6, lstar(c))) * 100,
  'C. HSL-L 绝对差 (百分点)': (s, c) => Math.abs(hslL(s) - hslL(c)),
};

for (const [name, fn] of Object.entries(algs)) {
  console.log('=== ' + name + ' ===');
  for (const [mode, { side, canvas }] of Object.entries(cases)) {
    const v = mode === 'light' ? fn(side, canvas) : fn(side, canvas);
    console.log(`  ${mode}: ${Number(v.toFixed(2))}%   (side=${side}, canvas=${canvas})`);
  }
}

console.log('\n=== 参考：对比度比 ===');
for (const [mode, { side, canvas }] of Object.entries(cases)) {
  console.log(`  ${mode}: ${cr(side, canvas)}:1`);
}

console.log('\n=== 参考：token 原始书写值 ===');
console.log('  浅色: --sidebar-background: 0 0% 98%   vs --background: 0 0% 100%');
console.log('  暗色: --sidebar-background: 240 5.9% 10% vs --background: 240 10% 3.9%');
console.log('  → HSL-L 绝对差：浅色 2 个百分点，暗色 6.1 个百分点');
