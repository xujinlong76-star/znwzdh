/**
 * 国内榜单补录守卫（2026-12-24，证据 verify-logs/famous-sites-1224/cn-top50.md）。
 *
 * 背景：站内国内榜真头部缺失/靠后、子站分区挤占主榜、中宏保险以
 * Tranco 129 的异常域名排名压过京东/抖音。本守卫钉住修复后的数据事实：
 *   1. P0 缺失 12 主站全部在 navigation.json 基线里；
 *   2. 提权 13 站 popularity 分达到国内头部量级（≥50，饿了么/华为含主站条目）；
 *   3. 中宏保险不在国内前 20 量级（分 < 京东/抖音/小红书且 < 50）；
 *   4. B 站分区 / 阿里云子产品 / 百度 AI 六连降权后低于母站 15 分以上。
 * 分数口径：score = 90 − 10·log10(Tranco 名次)（2026-12-24 Tranco top-1m），
 * App-first 站（微信/12306/饿了么/音乐）为人工保底，source 字段标注证据等级。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface NavItem { id: string; title: string; href: string }
interface PopEntry { id: string; url: string; score: number; tier?: string; source: string }

const nav = JSON.parse(
  readFileSync(new URL("../../web-overlay/src/navsphere/content/navigation.json", import.meta.url), "utf8"),
) as { navigationItems: Array<{ subCategories?: Array<{ items?: NavItem[] }> }> };
const pop = JSON.parse(
  readFileSync(new URL("../src/popularity-data.json", import.meta.url), "utf8"),
) as { entries: PopEntry[] };

const navSites: NavItem[] = nav.navigationItems.flatMap((c) =>
  (c.subCategories ?? []).flatMap((s) => s.items ?? []),
);
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const navByHost = (host: string) => navSites.filter((s) => hostOf(s.href) === host);
const popByHost = (host: string) =>
  pop.entries.filter((e) => hostOf(e.url) === host).sort((a, b) => b.score - a.score)[0];

const P0_HOSTS = [
  "weixin.qq.com", "wx.qq.com", "tencent.com", "bytedance.com", "netease.com",
  "xiaomi.com", "360.cn", "10086.cn", "10010.com", "189.cn",
  "antgroup.com", "alibabagroup.com",
];

describe("国内榜单补录（2026-12-24）", () => {
  it("P0 缺失 12 主站全部在导航基线", () => {
    for (const host of P0_HOSTS) {
      expect(navByHost(host).length, `${host} 应在 navigation.json`).toBeGreaterThan(0);
      expect(popByHost(host), `${host} 应有 popularity 条目`).toBeTruthy();
    }
  });

  it("提权 13 站达到国内头部量级（score ≥ 50）", () => {
    const boosted: Array<[string, string]> = [
      ["支付宝", "alipay.com"], ["爱奇艺", "iqiyi.com"], ["快手", "kuaishou.com"],
      ["天猫", "tmall.com"], ["携程", "ctrip.com"], ["滴滴", "didiglobal.com"],
      ["美团", "meituan.com"], ["拼多多", "pinduoduo.com"], ["华为", "huawei.com"],
      ["12306", "12306.cn"], ["网易云音乐", "music.163.com"], ["QQ音乐", "y.qq.com"],
      ["饿了么", "ele.me"],
    ];
    for (const [name, host] of boosted) {
      const entry = popByHost(host);
      expect(entry, `${name} 应有 popularity 条目`).toBeTruthy();
      expect(entry!.score, `${name} score=${entry!.score} 应 ≥50`).toBeGreaterThanOrEqual(50);
    }
    // 华为/饿了么主站须在导航基线（此前只有华为小艺/淘宝闪购子站）
    expect(navByHost("huawei.com").length).toBeGreaterThan(0);
    expect(navByHost("ele.me").some((s) => s.title.includes("饿了么"))).toBe(true);
  });

  it("微信主站 App-first 保底（score ≥ 60）", () => {
    expect(popByHost("weixin.qq.com")!.score).toBeGreaterThanOrEqual(60);
    expect(popByHost("wx.qq.com")!.score).toBeGreaterThanOrEqual(55);
  });

  it("中宏保险不在国内前 20 量级", () => {
    const manulife = popByHost("manulife-sinochem.com")!;
    expect(manulife.score).toBeLessThan(50);
    for (const host of ["jd.com", "douyin.com", "xiaohongshu.com"]) {
      expect(manulife.score).toBeLessThan(popByHost(host)!.score);
    }
  });

  it("子站/分区降权：低于母站 15 分以上", () => {
    const bili = popByHost("bilibili.com")!.score;
    for (const path of ["/v/knowledge/", "/documentary"]) {
      const sub = pop.entries.find((e) => e.url.includes(`bilibili.com${path}`))!;
      expect(sub.score, `B站${path}`).toBeLessThanOrEqual(bili - 15);
    }
    const aliyun = popByHost("aliyun.com")!.score;
    for (const path of ["/product/pts", "/product/yunxiao"]) {
      const sub = pop.entries.find((e) => e.url.includes(`aliyun.com${path}`))!;
      expect(sub.score, `阿里云${path}`).toBeLessThanOrEqual(aliyun - 15);
    }
    for (const host of ["ducut.baidu.com", "huixiang.baidu.com", "zuojia.baidu.com", "dujia.baidu.com", "ernie.baidu.com", "comate.baidu.com"]) {
      expect(popByHost(host)!.score, host).toBeLessThan(50);
    }
  });
});
