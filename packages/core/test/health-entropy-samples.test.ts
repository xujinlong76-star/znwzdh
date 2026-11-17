/**
 * Wave B ②：三样本熵值钉住测试（防文案再次漂移）。
 *
 * 背景：health-panel.tsx 的文案原先写「正常技术站 H ≥ 3.5；空白/停放页 H < 2.0」，
 * 但默认停放样本实测 H = 4.2554——字符级 Shannon 熵下自然文本普遍在 4–6 之间，
 * 2.0 根本不是停放页的量级。停放样本实际靠 19 条关键词检出（5 处命中），
 * 而非熵值；熵 < 2.0 只对空白/高度重复模板页才成立（本文件末尾的重复字符用例
 * 证明该分支真实可达）。文案已按此改写，本测试钉住三样本 H 值与检出方式。
 */
import { describe, expect, it } from 'vitest';
import {
  auditPageHealth,
  calculateShannonEntropy,
  stripHtmlToText,
} from '../src/health-sentinel';

// 与 health-panel.tsx 的 SAMPLE_HTMLS 逐字一致（面板不导出样本，测试侧复制）。
const SAMPLE_HTMLS = {
  normal: `<!DOCTYPE html><html><body><h1>React 用于构建 Web 的库</h1><p>通过组合组件快速搭建现代化交互式 Web 应用。声明式视图、组件化架构，以及与 Vite 和 Next.js 的无缝整合。</p></body></html>`,
  parked: `<html><body><h1>This domain is for sale! Buy this domain on Dan.com</h1><p>Inquire about this domain or renew this domain name. HugeDomains parking network.</p></body></html>`,
  soft404: `<html><head><title>Page Not Found</title></head><body><h1>404 Not Found 页面未找到</h1><p>请返回首页或者访问其他链接</p></body></html>`,
};

describe('health 样本熵值：文案口径与实测一致（Wave B ②）', () => {
  it('三样本 H 值：停放 4.2554 / 正常 5.3375 / 软 404 4.6756，空串 0', () => {
    expect(calculateShannonEntropy(stripHtmlToText(SAMPLE_HTMLS.parked))).toBe(4.2554);
    expect(calculateShannonEntropy(stripHtmlToText(SAMPLE_HTMLS.normal))).toBe(5.3375);
    expect(calculateShannonEntropy(stripHtmlToText(SAMPLE_HTMLS.soft404))).toBe(4.6756);
    expect(calculateShannonEntropy('')).toBe(0);
  });

  it('停放样本靠关键词检出而非熵值：H ≈ 4.25 远高于 2.0，仍判疑似停放', () => {
    const audit = auditPageHealth('https://example.com/demo', SAMPLE_HTMLS.parked);
    expect(audit.shannonEntropy).toBe(4.2554);
    expect(audit.shannonEntropy).toBeGreaterThan(2.0);
    expect(audit.status).toBe('SUSPICIOUS_PARKED');
    expect(audit.matchedParkingKeywords.length).toBeGreaterThanOrEqual(2);
    expect(audit.matchedParkingKeywords).toContain('dan.com');
    expect(audit.reason).toContain('关键词');
  });

  it('正常样本健康、软 404 样本靠关键词判 SOFT_404', () => {
    const normal = auditPageHealth('https://example.com/demo', SAMPLE_HTMLS.normal);
    expect(normal.status).toBe('HEALTHY');
    expect(normal.matchedParkingKeywords).toEqual([]);

    const soft404 = auditPageHealth('https://example.com/demo', SAMPLE_HTMLS.soft404);
    expect(soft404.status).toBe('SOFT_404');
    expect(soft404.matchedParkingKeywords.length).toBeGreaterThanOrEqual(1);
  });

  it('熵 < 2.0 分支真实可达：高度重复文本（H = 0）才走熵值判停放', () => {
    const repeated = auditPageHealth(
      'https://example.com/demo',
      `<html><body><p>${'a'.repeat(200)}</p></body></html>`,
    );
    expect(repeated.shannonEntropy).toBe(0);
    expect(repeated.status).toBe('SUSPICIOUS_PARKED');
    expect(repeated.reason).toContain('熵极低');
  });
});
