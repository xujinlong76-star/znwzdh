/**
 * D-01：管理大盘指标必须真实——禁止合成曲线与写死历史。
 *
 * 此前 24h 流量图永远走写死波形合成（中枢无逐时字段）、5 条 KPI
 * sparkline 前六点编造、零流量 SLA 显示 100%、runtime 缺席时默认
 * 假数 18/28/65/12。中枢现已提供逐时采样（metrics.hourly），前端
 * 只许画真实数据：无采样显空态，趋势线只画本次会话真实采样。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "..", "src");

function read(rel: string): string {
  return readFileSync(resolve(SRC, rel), "utf8");
}

describe("流量图只画真实逐时采样", () => {
  const chart = read("components/admin/dashboard/dashboard-traffic-chart.tsx");

  it("无合成波形函数与假默认数", () => {
    expect(chart).not.toContain("generateSynthesizedPoints");
    expect(chart).not.toContain("hourlyFactors");
    expect(chart).not.toMatch(/totalRequests \|\| 4200/);
  });

  it("无采样时显空态文案", () => {
    expect(chart).toContain("暂无逐时采样");
  });

  it("异常页签按真实 5xx 计数（不拿含 4xx 的综合错误率冒充）", () => {
    expect(chart).toContain("error5xx");
    expect(chart).not.toContain("综合错误率");
  });
});

describe("KPI 趋势线只画真实采样", () => {
  const client = read("app/admin/AdminDashboardClient.tsx");

  it("无写死历史数组", () => {
    expect(client).not.toContain("[98.1, 98.6");
    expect(client).not.toContain("[10, 14, 18");
    expect(client).not.toContain("[5, 12, 8");
    expect(client).not.toContain("[8, 14, 11");
    expect(client).not.toContain("[45, 62, 78");
    expect(client).not.toContain("totalSites - 15");
  });

  it("健康度无数据时显占位而非 100%", () => {
    expect(client).not.toContain(": '100%'");
  });

  it("流量图传入中枢逐时采样且无假默认数", () => {
    expect(client).toContain("runtime?.hourly");
    expect(client).not.toContain("?? 18}");
    expect(client).not.toContain("?? 28}");
    expect(client).not.toContain("?? 65}");
    expect(client).not.toContain("?? 0.2}");
  });
});

describe("状态甜甜圈零流量诚实空态", () => {
  const donut = read("components/admin/dashboard/dashboard-status-donut.tsx");

  it("零请求不显 100% SLA、不画满格绿环", () => {
    expect(donut).not.toContain("'100.0'");
    expect(donut).toContain("暂无请求");
  });
});

describe("Sparkline 少于 2 个真实点时显占位", () => {
  const spark = read("components/admin/dashboard/dashboard-sparkline.tsx");

  it("不补假 0 点", () => {
    expect(spark).not.toContain("[0, ...(data.length === 1");
    expect(spark).toContain("暂无趋势");
  });
});
