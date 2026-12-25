/**
 * A3 场景包一键办成（后端）守卫测试（先红后绿）。
 *
 * 覆盖：
 *  1. 学生 / 办公 / 政务 / 长辈 / 追剧 / AI 六大任务流全部在 SCENE_PACKS 有真实包（总数仍 ≤26）；
 *  2. 核心六包每步均配分类门控（1–2 个真实分类 id）、purpose、pins（≤2）与对齐的 stepTips；
 *  3. 分类门控优先（不混入跨类噪声）；门控召回为空时整步回落关键词并标 fallback=true（相关推荐）；
 *  4. reason 只渲染一次简介（双简介不重复拼两遍），且带「用途——简介（属于『分类』分类）」证据理由；
 *  5. 全部 pinned 站点 ID 真实存在于 navigation.json，零广告零假评分。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { SCENE_META, SCENE_PACKS, scenePackById } from "../src/ai-finder.ts";
import { resolveSceneDetail } from "../src/scene-resolve.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..", "..");

function loadNavSiteIds(): Set<string> {
  const raw = JSON.parse(
    readFileSync(resolve(REPO_ROOT, "apps/web-overlay/src/navsphere/content/navigation.json"), "utf8"),
  ) as {
    navigationItems?: Array<{
      items?: Array<{ id?: string }>;
      subCategories?: Array<{ items?: Array<{ id?: string }> }>;
    }>;
  };
  const ids = new Set<string>();
  for (const cat of raw.navigationItems ?? []) {
    for (const item of cat.items ?? []) if (item.id) ids.add(item.id);
    for (const sub of cat.subCategories ?? []) {
      for (const item of sub.items ?? []) if (item.id) ids.add(item.id);
    }
  }
  return ids;
}

const SIX_PILLAR_IDS = [
  "write-paper",  // 学生
  "make-ppt",     // 办公
  "gov-service",  // 政务（新增）
  "elder-life",   // 长辈（新增）
  "watch-drama",  // 追剧
  "build-agent",  // AI
] as const;

let dir: string;
let ctx: AppContext;
let govPortalId = "";
let socialId = "";
let noiseGovId = "";
let fallbackDramaId = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-scenes-a3-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));

  await ctx.repo.createCategory({ id: "reg-government-affairs", title: "政务办事", slug: "government-affairs" });
  await ctx.repo.createCategory({ id: "reg-weather-and-environment", title: "气象与环境", slug: "weather-env" });
  await ctx.repo.createCategory({ id: "reg-transit-and-mobility", title: "交通与出行", slug: "transit-mobility" });
  await ctx.repo.createCategory({ id: "reg-noise-ads", title: "门控外干扰分类", slug: "noise-ads" });

  // 门控内真实政务站（createSite 生成内部 UUID，记录实际返回 id 用于精确断言）
  govPortalId = (await ctx.repo.createSite({
    url: "https://gjzwfw.www.gov.cn",
    title: "国家政务服务平台",
    description: "全国一体化政务服务总入口，跨省通办与事项查询",
    categoryId: "reg-government-affairs",
    tags: ["政务", "社保", "医保"],
  })).id;
  socialId = (await ctx.repo.createSite({
    url: "https://www.12333.gov.cn/",
    title: "12333 人社服务",
    description: "人力资源社会保障部官方平台：社保查询、就业服务与人社业务办理",
    categoryId: "reg-government-affairs",
    tags: ["社保", "人社"],
  })).id;
  // 门控外噪声站（词法命中「政务/社保」，但分类不在 reg-government-affairs）
  noiseGovId = (await ctx.repo.createSite({
    url: "https://noise.example.com/gov",
    title: "国家政务社保培训代办广告站",
    description: "国家政务社保关键词干扰项",
    categoryId: "reg-noise-ads",
    tags: ["国家政务", "社保"],
  })).id;
  // 出行站（第 3 步门控 reg-transit-and-mobility）
  await ctx.repo.createSite({
    url: "https://www.12306.cn",
    title: "铁路 12306",
    description: "火车票与高铁票官方购票平台",
    categoryId: "reg-transit-and-mobility",
    tags: ["火车票", "购票"],
  });
  // 门控外关键词站（用于测 elder-life 第三步无短剧分类站点时自动回落关键词并标 fallback=true）
  fallbackDramaId = (await ctx.repo.createSite({
    url: "https://drama.example.com/",
    title: "精选免费短剧合集",
    description: "长辈也能看懂的短剧与影视推荐",
    categoryId: "reg-noise-ads",
    tags: ["短剧", "影视"],
  })).id;
});

afterAll(async () => {
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("A3 场景包一键办成（六大任务流 + 分类门控 + 回落标注）", () => {
  it("覆盖学生/办公/政务/长辈/追剧/AI 六大场景，且总数钉死为 26", () => {
    expect(SCENE_PACKS.length).toBe(26);
    for (const id of SIX_PILLAR_IDS) {
      const pack = scenePackById(id);
      expect(pack, `缺少六大支柱场景: ${id}`).toBeTruthy();
      expect(SCENE_META[id], `缺少 SCENE_META: ${id}`).toBeTruthy();
      expect(SCENE_META[id]!.stepTips?.length, `${id} stepTips 未与步骤对齐`).toBe(pack!.steps.length);
      for (const step of pack!.steps) {
        expect(step.purpose?.trim().length, `${id}/${step.label} 缺 purpose`).toBeGreaterThan(0);
        expect(step.categories?.length ?? 0, `${id}/${step.label} 须配 1–2 个分类门控`).toBeGreaterThanOrEqual(1);
        expect(step.categories!.length).toBeLessThanOrEqual(2);
        expect(step.pins?.length ?? 0, `${id}/${step.label} pins 不得超 2 个`).toBeLessThanOrEqual(2);
      }
    }
  });

  it("全部 pins 站点 ID 真实存在于 navigation.json，零虚假评分", () => {
    const navIds = loadNavSiteIds();
    const fakeRe = /(4\.\d分|5\.0分|5星|10万\+|全网第一|全网最全)/i;
    for (const id of SIX_PILLAR_IDS) {
      const pack = scenePackById(id)!;
      expect(`${pack.title} ${pack.description} ${pack.intro}`).not.toMatch(fakeRe);
      for (const step of pack.steps) {
        for (const pin of step.pins ?? []) {
          expect(navIds.has(pin), `${id}/${step.label} 钉选站点不在 navigation.json: ${pin}`).toBe(true);
        }
      }
    }
    expect(existsSync(resolve(REPO_ROOT, "apps/web-overlay/src/components/scenes/scene-share-button.tsx"))).toBe(true);
  });

  it("假数据守卫：cost=free 包不得含购票/寄件/VIP/会员解锁/付费 pin；诚实措辞与长辈模式对齐", () => {
    const navRaw = JSON.parse(
      readFileSync(resolve(REPO_ROOT, "apps/web-overlay/src/navsphere/content/navigation.json"), "utf8"),
    ) as {
      navigationItems?: Array<{
        items?: Array<{ id?: string; description?: string }>;
        subCategories?: Array<{ items?: Array<{ id?: string; description?: string }> }>;
      }>;
    };
    const descById = new Map<string, string>();
    for (const cat of navRaw.navigationItems ?? []) {
      for (const item of cat.items ?? []) if (item.id) descById.set(item.id, item.description ?? "");
      for (const sub of cat.subCategories ?? []) {
        for (const item of sub.items ?? []) if (item.id) descById.set(item.id, item.description ?? "");
      }
    }
    const paidSignalRe = /(购票|寄件|按单计费|会员解锁|VIP|付费|看广告免费|部分免费)/i;
    for (const pack of SCENE_PACKS) {
      if (SCENE_META[pack.id]?.cost !== "free") continue;
      for (const step of pack.steps) {
        for (const pin of step.pins ?? []) {
          const pinDesc = descById.get(pin) ?? "";
          expect(pinDesc, `cost=free 包 ${pack.id} 的 pin ${pin} 含收费/购票/会员信号: ${pinDesc}`).not.toMatch(paidSignalRe);
        }
      }
    }
    // 必修 ①②③ 措辞与口径核对
    const gov = scenePackById("gov-service")!;
    const elder = scenePackById("elder-life")!;
    expect(SCENE_META["gov-service"]!.cost).toBe("mixed");
    expect(SCENE_META["elder-life"]!.cost).toBe("mixed");
    expect(gov.description).not.toContain("只收录权威政府及公共服务官网");
    expect(elder.description).not.toContain("免费看短剧与影视");
    expect(elder.description).toContain("长辈模式");
    expect(elder.description).not.toContain("字大清晰一步直达");
    expect(elder.steps[2]!.label).not.toContain("免费看短剧");
  });

  it("gov-service 分类门控优先拦截噪声；elder-life 空门控自动回落标 fallback=true；双简介只出现一次", async () => {
    const gov = scenePackById("gov-service")!;
    const govRes = await resolveSceneDetail(ctx, gov);
    const govAllIds = govRes.detail.steps.flatMap((s) => s.sites.map((x) => x.siteId));
    expect(govAllIds).toContain(govPortalId);
    expect(govAllIds).toContain(socialId);
    expect(govAllIds).not.toContain(noiseGovId);

    // 证据理由含本步用途与简介（既有契约「purpose——description」），且简介原句只出现一次
    const firstSite = govRes.detail.steps[0]!.sites.find((x) => x.siteId === govPortalId)!;
    expect(firstSite.reason).toContain("先从官方总入口核实办事材料与跨省通办路径");
    expect(firstSite.reason).toContain("全国一体化政务服务总入口");
    expect(firstSite.reason.split("全国一体化政务服务总入口").length - 1).toBe(1);

    // elder-life 第三步（短剧）当前测试库无 reg-short-drama-free / reg-long-video 站点，应自动回落并标 fallback=true
    const elder = scenePackById("elder-life")!;
    const elderRes = await resolveSceneDetail(ctx, elder);
    const dramaStep = elderRes.detail.steps.find((s) => s.label.includes("第三步"));
    expect(dramaStep).toBeTruthy();
    expect(dramaStep!.fallback).toBe(true);
    expect(dramaStep!.sites.map((s) => s.siteId)).toContain(fallbackDramaId);
  });
});
