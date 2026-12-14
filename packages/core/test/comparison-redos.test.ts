import { describe, it, expect } from 'vitest';
import {
  parseTechComparisonQuery,
  splitLooseComparisonQuery,
  splitStrictComparisonQuery,
} from '../src/index.ts';

/**
 * ReDoS 回归（CodeQL js/polynomial-redos，PR #650 注解 comparison.ts:233 /
 * recipes.ts:384）：对比查询切分由懒惰量词正则改为线性扫描，
 * 与旧正则逐例等价，对抗串（a + 大量 \t）快速完成。
 */
describe('splitStrictComparisonQuery（旧正则等价）', () => {
  it('常规与边界用例', () => {
    expect(splitStrictComparisonQuery('react vs vue')).toEqual(['react', 'vue']);
    expect(splitStrictComparisonQuery('vue 对比 react')).toEqual(['vue', 'react']);
    expect(splitStrictComparisonQuery('a  vs  b')).toEqual(['a', 'b']);
    expect(splitStrictComparisonQuery('a vsx vs b')).toEqual(['a vsx', 'b']);
    expect(splitStrictComparisonQuery('a / b')).toEqual(['a', 'b']);
    expect(splitStrictComparisonQuery('a/b')).toBeNull();
    expect(splitStrictComparisonQuery('a vs')).toBeNull();
    expect(splitStrictComparisonQuery('react教程')).toBeNull();
    expect(splitStrictComparisonQuery('a\nb vs c')).toBeNull();
    expect(splitStrictComparisonQuery('a \n vs b')).toEqual(['a', 'b']);
  });
});

describe('splitLooseComparisonQuery（旧正则等价）', () => {
  it('常规与边界用例', () => {
    expect(splitLooseComparisonQuery('a和b哪个好')).toEqual(['a', 'b']);
    expect(splitLooseComparisonQuery('a与b')).toEqual(['a', 'b']);
    expect(splitLooseComparisonQuery('参与和讨论')).toEqual(['参', '和讨论']); // 最早分隔词「与」
    expect(splitLooseComparisonQuery('a VS. b')).toEqual(['a', '. b']);
    expect(splitLooseComparisonQuery('a vs.b')).toEqual(['a', 'b']);
    expect(splitLooseComparisonQuery('a和对比')).toEqual(['a', '对比']);
    expect(splitLooseComparisonQuery('a vs b对比对比')).toEqual(['a', 'b对比']);
    expect(splitLooseComparisonQuery('avsb')).toBeNull();
    expect(splitLooseComparisonQuery('a和')).toBeNull();
  });
});

describe('对比切分对抗串快速完成', () => {
  it('长空白/长分隔词串不回溯', () => {
    const evils = [
      'a' + '\t'.repeat(100_000),
      'a与' + '\t'.repeat(100_000),
      'a vs b\n' + ' vs c'.repeat(20_000),
    ];
    for (const evil of evils) {
      const start = Date.now();
      splitStrictComparisonQuery(evil);
      splitLooseComparisonQuery(evil);
      expect(Date.now() - start).toBeLessThan(1000);
    }
    expect(parseTechComparisonQuery('react vs vue')).not.toBeNull();
  });
});
