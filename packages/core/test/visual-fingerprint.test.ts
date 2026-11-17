/**
 * visual-fingerprint.ts 覆盖：颜色换算、WCAG 对比度、色彩距离、
 * 调色板视觉指纹的情绪/评级/和谐度全分支。
 */
import { describe, expect, it } from "vitest";
import {
  analyzeColorPalette,
  analyzeVisualFingerprint,
  calculateContrastRatio,
  colorDistance,
  getRelativeLuminance,
  hexToRgb,
  rgbToHex,
  rgbToHsl,
} from "../src/visual-fingerprint.ts";

describe("hexToRgb / rgbToHex / rgbToHsl", () => {
  it("6 位与 3 位 hex 互转；无 # 前缀也可", () => {
    expect(hexToRgb("#ff0000")).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb("00ff00")).toEqual({ r: 0, g: 255, b: 0 });
    expect(hexToRgb("#fff")).toEqual({ r: 255, g: 255, b: 255 });
    expect(hexToRgb("#abc")).toEqual({ r: 170, g: 187, b: 204 });
    expect(rgbToHex({ r: 255, g: 0, b: 0 })).toBe("#ff0000");
  });

  it("非法 hex 返回黑；rgbToHex 钳制越界并四舍五入", () => {
    expect(hexToRgb("zzz")).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb("")).toEqual({ r: 0, g: 0, b: 0 });
    expect(rgbToHex({ r: 300, g: -5, b: 128 })).toBe("#ff0080");
    expect(rgbToHex({ r: 254.6, g: 0, b: 0 })).toBe("#ff0000");
  });

  it("rgbToHsl：红/绿/蓝/灰的色相与饱和度", () => {
    expect(rgbToHsl({ r: 255, g: 0, b: 0 })).toEqual({ h: 0, s: 100, l: 50 });
    expect(rgbToHsl({ r: 0, g: 255, b: 0 })).toEqual({ h: 120, s: 100, l: 50 });
    expect(rgbToHsl({ r: 0, g: 0, b: 255 })).toEqual({ h: 240, s: 100, l: 50 });
    expect(rgbToHsl({ r: 128, g: 128, b: 128 })).toEqual({ h: 0, s: 0, l: 50 });
  });
});

describe("getRelativeLuminance / calculateContrastRatio / colorDistance", () => {
  it("黑 0 白 1；黑白对比度 21；同色对比度 1", () => {
    expect(getRelativeLuminance({ r: 0, g: 0, b: 0 })).toBe(0);
    expect(getRelativeLuminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 5);
    expect(calculateContrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBe(21);
    expect(calculateContrastRatio({ r: 10, g: 20, b: 30 }, { r: 10, g: 20, b: 30 })).toBe(1);
    // 顺序无关：前景/背景互换结果相同
    expect(
      calculateContrastRatio({ r: 255, g: 255, b: 255 }, { r: 0, g: 0, b: 0 }),
    ).toBe(21);
  });

  it("colorDistance：同色 0，黑白为 sqrt(3*255²)", () => {
    expect(colorDistance({ r: 1, g: 2, b: 3 }, { r: 1, g: 2, b: 3 })).toBe(0);
    expect(colorDistance({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBeCloseTo(
      Math.sqrt(3 * 255 * 255),
      5,
    );
    expect(colorDistance({ r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 0 })).toBe(255);
  });
});

describe("analyzeVisualFingerprint", () => {
  // B4 改写：连续计分后默认双色为 93（基础 70 + 对比度连续项 ≈12.95 + 色相连续项 6.4
  // + 饱和层次 ≈1.58 + 明度层次 1.68，四舍五入），不再默认满分。
  it("默认深色底+浅色字：AAA 级，和谐度 93（连续计分，不再默认满分）", () => {
    const report = analyzeVisualFingerprint(["#3b82f6", "#10b981"]);
    expect(report.wcagPassLevel).toBe("AAA");
    expect(report.wcagContrastRatio).toBeGreaterThanOrEqual(7);
    expect(report.harmonyScore).toBe(93);
    expect(report.recommendations).toEqual([]);
  });

  it("空调色板用默认双色兜底", () => {
    const report = analyzeVisualFingerprint([]);
    expect(report.dominantColors).toEqual(["#3b82f6", "#10b981"]);
  });

  it("情绪分支：cyberpunk / matrix / ocean / warm / vibrant / minimalist", () => {
    // 青 + 品红霓虹
    expect(analyzeVisualFingerprint(["#00ffff", "#ff00ff"]).detectedMood).toBe("cyberpunk");
    // 深绿矩阵（平均亮度 < 45）
    expect(analyzeVisualFingerprint(["#006400"]).detectedMood).toBe("matrix");
    // 高饱和海洋蓝
    expect(analyzeVisualFingerprint(["#0066ff"]).detectedMood).toBe("ocean");
    // 面板「蔚蓝深海」三色：青 + 深蓝，品红区间 290–340 内无色——曾因
    // (h >= 290 || h <= 340) 恒真被误判为 cyberpunk，回归锁为 ocean
    expect(analyzeVisualFingerprint(["#0ea5e9", "#06b6d4", "#1e3a8a"]).detectedMood).toBe("ocean");
    // 高饱和暖橙
    expect(analyzeVisualFingerprint(["#ff8800"]).detectedMood).toBe("warm");
    // 高饱和红：不属于前四类，饱和度 ≥75 → vibrant
    expect(analyzeVisualFingerprint(["#ff0000"]).detectedMood).toBe("vibrant");
    // 低饱和灰 → minimalist
    expect(analyzeVisualFingerprint(["#808080"]).detectedMood).toBe("minimalist");
  });

  // B4 改写：AA 档仍 +10 分，但基础分 75→70，总分 85→80。
  it("AA 级：对比度 4.5–7 之间时 +10 分", () => {
    const report = analyzeVisualFingerprint(["#808080"], "#ffffff", "#767676");
    expect(report.wcagPassLevel).toBe("AA");
    expect(report.wcagContrastRatio).toBeGreaterThanOrEqual(4.5);
    expect(report.wcagContrastRatio).toBeLessThan(7);
    expect(report.harmonyScore).toBe(80);
  });

  // B4 改写：Fail 仍 -25 分，但基础分 75→70，总分 50→45。
  it("Fail 级：对比度不足时 -25 分并给出建议", () => {
    const report = analyzeVisualFingerprint(["#808080"], "#ffffff", "#eeeeee");
    expect(report.wcagPassLevel).toBe("Fail");
    expect(report.harmonyScore).toBe(45);
    expect(report.recommendations.some((r) => r.includes("文本对比度不足"))).toBe(true);
  });

  // B4 改写：色相项改连续计分（峰值跨度 30°），默认对比度 17.06 对应连续项 ≈12.95。
  // 红+品红（跨度 300，互补 +5；饱和层次 +1；明度层次 0）→ 89；
  // 红+橙红（跨度 16，色相项 ≈8.13；饱和层次 +1）→ 92；
  // 单红（无多色项）→ 83。
  it("色相分散度：互补色 +5，相似色连续计分", () => {
    // 红(0°) 与品红(300°)：色相差 300 > 240 → +5（默认对比度 AAA 连续项 ≈12.95）
    const complementary = analyzeVisualFingerprint(["#ff0000", "#ff00ff"]);
    expect(complementary.harmonyScore).toBe(89);
    // 红(0°) 与橙红(16°)：色相差 16，连续项 ≈8.13
    const analogous = analyzeVisualFingerprint(["#ff0000", "#ff4400"]);
    expect(analogous.harmonyScore).toBe(92);
    // 单色：无色相分散度分支
    const single = analyzeVisualFingerprint(["#ff0000"]);
    expect(single.harmonyScore).toBe(83);
  });

  it("高饱和高亮度并存时提示视觉疲劳", () => {
    const report = analyzeVisualFingerprint(["#ffc0c0"]);
    expect(report.averageSaturation).toBeGreaterThan(85);
    expect(report.averageLuminance).toBeGreaterThan(85);
    expect(report.recommendations.some((r) => r.includes("视觉疲劳"))).toBe(true);
  });

  // B4 新增：面板 5 个预设分数互不相同，且与肉眼观感排序一致
  // （温暖夕阳 > 蔚蓝深海 > 黑客矩阵 > 极简纯白 > 赛博朋克；赛博朋克色相跨度 120°、
  // 饱和度离散最大，本就最不“和谐”）；分数钉死，防回流到恒满分。
  it("B4：5 个面板预设和谐度互不相同", () => {
    const presets = [
      { name: "赛博朋克", palette: ["#00ffff", "#ff00ff", "#1e1b4b"], bg: "#030712", text: "#f9fafb", score: 86 },
      { name: "黑客矩阵", palette: ["#10b981", "#22c55e", "#064e3b"], bg: "#022c22", text: "#ecfdf5", score: 95 },
      { name: "蔚蓝深海", palette: ["#0ea5e9", "#06b6d4", "#1e3a8a"], bg: "#0f172a", text: "#f8fafc", score: 96 },
      { name: "温暖夕阳", palette: ["#f97316", "#eab308", "#7c2d12"], bg: "#1c1917", text: "#fef3c7", score: 97 },
      { name: "极简纯白", palette: ["#64748b", "#94a3b8", "#cbd5e1"], bg: "#ffffff", text: "#0f172a", score: 92 },
    ];
    const scores = presets.map((p) => {
      const report = analyzeVisualFingerprint(p.palette, p.bg, p.text);
      expect(report.harmonyScore).toBe(p.score);
      return report.harmonyScore;
    });
    expect(new Set(scores).size).toBe(5);
  });

  // B4 新增：极端输入不崩、分数落在 [10,100]。
  it("B4：极端输入（单色、黑白、低对比）分数落在 [10,100] 且不崩", () => {
    const cases = [
      analyzeVisualFingerprint(["#808080"], "#ffffff", "#000000"),
      analyzeVisualFingerprint(["#000000", "#ffffff"], "#000000", "#ffffff"),
      analyzeVisualFingerprint(["#808080"], "#ffffff", "#eeeeee"),
      analyzeVisualFingerprint(["#ff0000"]),
      analyzeVisualFingerprint([]),
    ];
    for (const report of cases) {
      expect(Number.isFinite(report.harmonyScore)).toBe(true);
      expect(report.harmonyScore).toBeGreaterThanOrEqual(10);
      expect(report.harmonyScore).toBeLessThanOrEqual(100);
    }
  });

  it("analyzeColorPalette 是同义别名（注意前景/背景参数顺序）", () => {
    const direct = analyzeVisualFingerprint(["#ff0000"], "#0f172a", "#ffffff");
    const alias = analyzeColorPalette(["#ff0000"], "#ffffff", "#0f172a");
    expect(alias).toEqual(direct);
  });
});
