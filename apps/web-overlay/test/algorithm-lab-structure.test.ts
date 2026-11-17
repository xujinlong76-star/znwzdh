import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * algorithm-lab 拆分守卫（第五批 A1）。
 *
 * 2216 行巨石组件按 12 个实验区拆成 src/components/algorithm-lab/*.tsx 独立面板。
 * 拆分是纯搬运（状态随面板走、TabsContent 门控留在壳里），本守卫锁两件事：
 * 1. 12 个实验区的 tab 值与标志性文案一个都不能少（防拆丢）；
 * 2. 壳文件保持瘦（< 700 行）——防「拆完又长回去」。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRead(rel: string): string {
  const p = resolve(HERE, "..", "..", "web-overlay", rel);
  if (!existsSync(p)) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(p, "utf8");
}

const SECTIONS: Array<{ tab: string; anchor: string }> = [
  { tab: "linucb", anchor: "LinUCB 情境自适应多臂融合实时推演" },
  { tab: "hyperbolic", anchor: "庞加莱双曲圆盘（Poincaré Disk）平替拓扑推导" },
  { tab: "health", anchor: "Shannon 文本信息熵与防虚假 200 巡检引擎" },
  { tab: "intent", anchor: "0-RTT 推测意图预执行试验台" },
  { tab: "vault", anchor: "本地优先 E2EE 端到端加密金库" },
  { tab: "graph", anchor: "技术栈知识拓扑图谱与双向 Dijkstra 寻路" },
  { tab: "visual", anchor: "视觉指纹分析与 WCAG 2.1 色彩和谐度" },
  { tab: "webmcp", anchor: "浏览器端端侧 WebMCP JSON-RPC 2.0 通信总线" },
  { tab: "federated", anchor: "本地差分隐私 (LDP Laplace) 协同推荐引擎" },
  {
    tab: "speculation",
    anchor: "W3C Speculation Rules 自适应推测预渲染编译器",
  },
  {
    tab: "synthesizer",
    anchor: "动态 WebMCP 工具合成器与严苛 SSRF 纵深防护沙箱",
  },
  { tab: "mesh", anchor: "P2P Mesh 去中心化 CRDT 状态向量共识测试台" },
];

const PANEL_DIR = resolve(
  HERE,
  "..",
  "..",
  "web-overlay",
  "src",
  "components",
  "algorithm-lab",
);

/** 壳 + 全部面板的联合源文本（拆分前后都成立） */
function combinedSource(): string {
  const parts = [overlayRead("src/components/algorithm-lab.tsx")];
  if (existsSync(PANEL_DIR)) {
    for (const f of readdirSync(PANEL_DIR)) {
      if (f.endsWith(".tsx"))
        parts.push(readFileSync(resolve(PANEL_DIR, f), "utf8"));
    }
  }
  return parts.join("\n");
}

describe("algorithm-lab 拆分守卫", () => {
  it("12 个实验区的 tab 门控与标志文案齐全", () => {
    const src = combinedSource();
    for (const { tab, anchor } of SECTIONS) {
      expect(src, `tab 门控 ${tab}`).toContain(`value="${tab}"`);
      expect(src, `区块文案 ${anchor}`).toContain(anchor);
    }
  });

  it("壳文件保持瘦：拆分完成后 < 700 行且不再堆实验状态", () => {
    const shell = overlayRead("src/components/algorithm-lab.tsx");
    const lines = shell.split("\n").length;
    // 拆分完成前面板目录不存在，此时跳过行数断言（首跑即拆）
    if (!existsSync(PANEL_DIR)) return;
    expect(lines).toBeLessThan(700);
    // 12 个模块状态块注释应随面板迁走，壳里不再出现
    expect(shell).not.toContain("模块 1：LinUCB 状态");
    expect(shell).not.toContain("模块 12：P2P Mesh");
    // 壳只保留 activeTab 一个业务状态位
    expect(shell.match(/useState/g)?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it("面板组件一一对应 12 个实验区", () => {
    if (!existsSync(PANEL_DIR)) return;
  // trajectory-lab.tsx 是 speculation 实验区的沙箱子组件（与 SpeculationPanel 并列挂载），不是第 13 个实验区面板，不参与计数与导出守卫。
  const files = readdirSync(PANEL_DIR).filter((f) => f.endsWith(".tsx") && f !== "trajectory-lab.tsx");
    expect(files.length).toBe(12);
    for (const f of files) {
      const body = readFileSync(resolve(PANEL_DIR, f), "utf8");
      // Wave B ①：SpeculationPanel 改为接收共享 thresholds props（与 TrajectoryLab
      // 同步），不再是无参导出；守卫只锁“每个面板文件都导出一个 Panel 函数”。
      expect(body, f).toMatch(/export function \w+Panel\(/);
    }
  });

  it("算法页仍从壳渲染（路由不被拆分改坏）", () => {
    const page = overlayRead("src/app/algorithms/page.tsx");
    expect(page).toContain("AlgorithmLab");
  });
});

describe("知识星图：HITS 中心性展示", () => {
  // 2026-11-10：computeGraphCentrality（HITS：hubs/authorities，15 轮迭代 + L2 归一化）
  // 一直在 lib/knowledge-graph.ts 里实现完整，但**全仓零调用** ——
  // 算法实验室把图谱画出来了、能寻路、能算兼容度，却从没告诉用户
  // 「哪几个技术是这张图的枢纽、哪些是被依赖的权威」。
  // 本守卫锁住这条接线：引擎在、面板真的调用、两个榜单都有文案。
  it("面板真的调用 computeGraphCentrality 并渲染双榜", () => {
    const lib = overlayRead("src/lib/knowledge-graph.ts");
    expect(lib).toContain("export function computeGraphCentrality");

    const panel = overlayRead("src/components/algorithm-lab/graph-panel.tsx");
    // 必须真的 import 并调用（只 import 不调用等于没接）
    expect(panel).toContain("computeGraphCentrality");
    expect(panel).toContain("computeGraphCentrality(PRESET_TECH_GRAPH)");
    // 两侧榜单的文案与数据源都要在
    expect(panel).toContain("生态枢纽 (Hubs)");
    expect(panel).toContain("被依赖权威 (Authorities)");
    expect(panel).toContain("centrality.hubs");
    expect(panel).toContain("centrality.authorities");
    // 不许出现 Tailwind JIT 生成不了的动态色阶类（bg-${x}-500 这类不会产出 CSS）
    expect(/bg-\$\{/.test(panel)).toBe(false);
    expect(/text-\$\{/.test(panel)).toBe(false);
  });
});

describe("LinUCB 面板必须用真引擎，不许手工线性加权", () => {
  // 2026-11-10：这个面板此前是**手工线性加权冒充 LinUCB** ——
  // weight + 0.3 * (1 - lenNorm) 这种固定系数，既没有上下文特征向量 x、
  // 也没有 A 矩阵求逆与置信上界探索项 sqrt(x^T A^{-1} x)。
  // 而页面标题写的是「LinUCB 情境自适应多臂融合…动态求解最优置信上界权重」。
  // 真引擎 packages/core/src/linucb.ts 一直存在但零调用。
  // 本守卫锁住：面板必须从 core 镜像调用引擎，且不许再出现手写加权的痕迹。
  it("调用 createLinUCBModel / predictArmWeights / updateArmReward", () => {
    const panel = overlayRead("src/components/algorithm-lab/linucb-panel.tsx");
    // 走 core 镜像（apps/web 无法直接 import @navhub/core）
    expect(panel).toContain("from '@/lib/linucb'");
    expect(panel).toContain("createLinUCBModel(");
    expect(panel).toContain("predictArmWeights(");
    expect(panel).toContain("updateArmReward(");
    expect(panel).toContain("extractContextFeatures(");

    // 手写加权的痕迹必须消失（回归防线）
    expect(panel).not.toContain("arms.exact.weight + 0.3");
    expect(panel).not.toContain("cur.weight + 0.15");
    expect(panel).not.toContain("DEFAULT_ARMS");
  });

  it("A/B 对比展示第 5 维与本地复算，且标注本地模型不等同生产权重", () => {
    const panel = overlayRead("src/components/algorithm-lab/linucb-panel.tsx");
    expect(panel).toContain("digitRatio");
    expect(panel).toContain("labTop3");
    expect(panel).toContain("ResultRow");
    expect(panel).toContain("面板本地模型");
    expect(panel).toContain("不会写入生产 recordFeedback");
    const labAb = overlayRead("src/lib/lab-ab.ts");
    expect(labAb).toContain("LAB_STATIC_WEIGHTS");
    expect(labAb).toContain("labTop3");
    expect(labAb).toContain("1.4");
    expect(labAb).toContain("labCoverageFactor");
  });

  it("core 镜像已登记 linucb（否则 apps/web 会 TS2307 解析失败）", () => {
    // scripts/ 不在 overlay 里，且测试可能是 overlay/test 或镜像 apps/web/test 两种位置，
    // 所以向上逐级找仓库根（含 scripts/core-mirrors.json 的那一层）。
    let rootDir = HERE;
    let manifestPath = "";
    for (let i = 0; i < 6; i++) {
      const candidate = resolve(rootDir, "scripts", "core-mirrors.json");
      if (existsSync(candidate)) {
        manifestPath = candidate;
        break;
      }
      rootDir = resolve(rootDir, "..");
    }
    expect(manifestPath, "core-mirrors.json 应能在仓库根找到").not.toBe("");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const names: string[] = (manifest.verbatim ?? []).map(
      (e: { name: string }) => e.name,
    );
    expect(names).toContain("linucb");
  });

  it("镜像文件确实是 core 生成物（带 @core-mirror 标记）", () => {
    const mirror = overlayRead("src/lib/linucb.ts");
    expect(mirror).toContain("@core-mirror");
  });
});

  it('A/B 差异展示：小结 + 逐行徽章（Wave B ⑦）', () => {
    // 新模型下动态权重 = 静态先验 + 均匀探索项，两套 Top 3 通常完全相同；
    // 面板此前没有任何“是否相同”的提示，用户只能肉眼比对两列。B7 要求面板
    // 显式算差异：顶部小结 + 每行名次变化徽章（↑/↓/–/新入榜/已出榜）。
    const panel = overlayRead('src/components/algorithm-lab/linucb-panel.tsx')
    expect(panel).toContain('top3Diff(')
    expect(panel).toContain('ab-diff-summary')
    expect(panel).toContain('完全相同')
    expect(panel).toContain('处名次变化')
    expect(panel).toContain('新入榜')
    expect(panel).toContain('已出榜')
    expect(panel).toContain('ab-badge-s-')
    expect(panel).toContain('ab-badge-d-')
    const labAb = overlayRead('src/lib/lab-ab.ts')
    expect(labAb).toContain('export function top3Diff')
    expect(labAb).toContain('changedPositions')
  })

describe("庞加莱双曲面板必须用 core 引擎，不许手写距离公式", () => {
  // 2026-11-10：这个面板此前手写了 poincareDist2D，与 core 引擎有三处实质差异：
  //  1. 缺 clampToBall 边界钳制 —— 公式要求 ‖u‖<1，越界时 denom≤0 直接返回魔法值；
  //  2. 上界截断写 25.0（引擎 30.0），同场景两个答案；
  //  3. 打分缺 beta=1.5 指数，排序会不同。
  // 真引擎 packages/core/src/hyperbolic.ts（284 行，含 expMap0/logMap0/mobiusAdd/
  // lorentzDistance 等完整双曲几何）；洛伦兹距离由线上排序 routes/rank.ts 实际调用，
  // 庞加莱函数由本面板经 findTopAlternativesInHyperbolicSpace 调用（2026-11-11 核对）。
  it("调用 findTopAlternativesInHyperbolicSpace", () => {
    const panel = overlayRead(
      "src/components/algorithm-lab/hyperbolic-panel.tsx",
    );
    expect(panel).toContain("from '@/lib/hyperbolic'");
    expect(panel).toContain("findTopAlternativesInHyperbolicSpace(");
    // 手写距离公式必须消失（回归防线）
    expect(panel).not.toContain("function poincareDist2D");
    expect(panel).not.toContain("return 25.0");
    expect(panel).not.toContain("Math.exp(-dist / 2.5) * depthParity");
  });

  it("core 镜像已登记 hyperbolic 且文件带 @core-mirror 标记", () => {
    let rootDir = HERE;
    let manifestPath = "";
    for (let i = 0; i < 6; i++) {
      const candidate = resolve(rootDir, "scripts", "core-mirrors.json");
      if (existsSync(candidate)) {
        manifestPath = candidate;
        break;
      }
      rootDir = resolve(rootDir, "..");
    }
    expect(manifestPath).not.toBe("");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const names: string[] = (manifest.verbatim ?? []).map(
      (e: { name: string }) => e.name,
    );
    expect(names).toContain("hyperbolic");

    const mirror = overlayRead("src/lib/hyperbolic.ts");
    expect(mirror).toContain("@core-mirror");
    expect(mirror).toContain(
      "export function findTopAlternativesInHyperbolicSpace",
    );
    // 引擎必须真的带边界钳制（这是手写版缺的那一条）
    expect(mirror).toContain("clampToBall");
  });
});

describe("庞加莱圆盘标签锚点（Wave B ⑥）", () => {
  // 2026-11-17：四个前端框架节点与三个编辑器节点各自挤成一团，标签默认全朝
  // 右排布时 e2e 实测 1280px 下 9 对、360px 下 11 对包围盒相交（后渲染的盖住
  // 先渲染的）。修复只动本面板：给标签加逐节点锚点偏移 + whitespace-nowrap，
  // TECH_NODES 坐标与 hyperbolic.ts 引擎一律不动；两两不相交由 e2e 量测锁定。
  const panel = () =>
    overlayRead("src/components/algorithm-lab/hyperbolic-panel.tsx");

  it("8 个节点各有锚点，标签用 whitespace-nowrap 且带定位 testid", () => {
    expect(panel()).toContain("LABEL_ANCHORS");
    expect(panel()).toContain("react: 'right'");
    expect(panel()).toContain("vue: 'bottom'");
    expect(panel()).toContain("svelte: 'left-top'");
    expect(panel()).toContain("angular: 'top'");
    expect(panel()).toContain("fe_root: 'top-far'");
    expect(panel()).toContain("vscode: 'top'");
    expect(panel()).toContain("cursor: 'bottom-wide'");
    expect(panel()).toContain("zed: 'right'");
    expect(panel()).toContain("whitespace-nowrap");
    expect(panel()).toContain("poincare-label-");
    expect(panel()).toContain("poincare-disk");
    // 旧布局：标签是圆点右侧 flex 行的一部分（正是重叠的根源），必须消失
    expect(panel()).not.toContain("flex items-center gap-1.5 cursor-pointer");
  });

  it("TECH_NODES 坐标不动（锚点只移标签，不移圆点）", () => {
    expect(panel()).toContain("emb: [0.65, 0.2]");
    expect(panel()).toContain("emb: [0.63, 0.25]");
    expect(panel()).toContain("emb: [0.62, 0.28]");
    expect(panel()).toContain("emb: [0.67, 0.15]");
    expect(panel()).toContain("emb: [0.15, 0.05]");
    expect(panel()).toContain("emb: [-0.6, 0.3]");
    expect(panel()).toContain("emb: [-0.62, 0.32]");
    expect(panel()).toContain("emb: [-0.58, 0.35]");
  });
});

describe("防虚假 200 面板必须用 core 引擎，不许手写熵 + 硬编码词表", () => {
  // 2026-11-10：此面板此前手写 calculateTextEntropy 并内联硬编码 6 个停放关键词，
  // 而 core 的 health-sentinel 是完整引擎：
  //  - 19 条关键词（面板漏掉 dan.com / godaddy / sedo / 域名出售 / forbidden /
  //    access denied / blocked by cloudflare 等 13 条）；
  //  - stripHtmlToText() 独立函数（面板用单条正则近似，会漏掉 script/style）；
  //  - 支持视觉感知哈希比对与 confidence / textLength / truncated 感知。
  // 面板标题写的是「防虚假 200 巡检引擎」，就该用引擎。
  it("调用 auditPageHealth，且不再内联停放词表", () => {
    const panel = overlayRead("src/components/algorithm-lab/health-panel.tsx");
    expect(panel).toContain("from '@/lib/health-sentinel'");
    expect(panel).toContain("auditPageHealth(");
    // 手写实现与硬编码词表必须消失
    expect(panel).not.toContain("function calculateTextEntropy");
    expect(panel).not.toContain("'domain for sale', 'buy this domain'");
    // 引擎返回值要真的被用上（不是调了却丢掉）
    expect(panel).toContain("audit.shannonEntropy");
    expect(panel).toContain("audit.matchedParkingKeywords");
    expect(panel).toContain("audit.status");
  });

  it("熵文案与实测一致：不再声称停放页 H < 2.0，并注明判定信号", () => {
    const panel = overlayRead("src/components/algorithm-lab/health-panel.tsx");
    // 2026-11-17 Wave B ②：默认停放样本实测 H = 4.2554（自然文本通常 4–6），
    // 文案原先写「空白/停放页 H < 2.0」与演示数据自相矛盾；停放样本实际靠
    // 19 条关键词检出（health-entropy-samples.test.ts 钉住三样本 H 值）。
    expect(panel).not.toContain("停放页 H &lt; 2.0");
    expect(panel).not.toContain("停放页 H < 2.0");
    expect(panel).toContain("自然文本通常 4–6");
    expect(panel).toContain("停放样本实测 H ≈ 4.25");
    expect(panel).toContain("靠停放关键词检出而非熵值");
    // 结果区注明本次是哪个信号命中（关键词 / 熵值 / 内容量 / 截断感知）
    expect(panel).toContain("判定信号");
  });

  it("core 镜像已登记 health-sentinel 且带完整关键词表", () => {
    let rootDir = HERE;
    let manifestPath = "";
    for (let i = 0; i < 6; i++) {
      const candidate = resolve(rootDir, "scripts", "core-mirrors.json");
      if (existsSync(candidate)) {
        manifestPath = candidate;
        break;
      }
      rootDir = resolve(rootDir, "..");
    }
    expect(manifestPath).not.toBe("");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const names: string[] = (manifest.verbatim ?? []).map(
      (e: { name: string }) => e.name,
    );
    expect(names).toContain("health-sentinel");

    const mirror = overlayRead("src/lib/health-sentinel.ts");
    expect(mirror).toContain("@core-mirror");
    expect(mirror).toContain("export function auditPageHealth");
    expect(mirror).toContain("DOMAIN_PARKING_KEYWORDS");
    // 关键词必须比手写版那 6 条多（这是本次修复的核心收益）
    expect(mirror).toContain("dan.com");
    expect(mirror).toContain("blocked by cloudflare");
  });
});
describe("算法实验室 W1-2：LDP ε 滑块 + 分布对比 + 加噪排序", () => {
  const panel = () =>
    overlayRead("src/components/algorithm-lab/federated-panel.tsx");
  const lib = () => overlayRead("src/lib/lab-ldp.ts");

  it("ε 由 5 档按钮改为 range 滑块 0.2–5 step 0.1，并保留 5 档 chips", () => {
    expect(panel()).toContain('type="range"');
    expect(panel()).toContain('aria-label="隐私预算 ε"');
    expect(panel()).toContain("LDP_EPSILON_PRESETS");
    expect(panel()).toContain("LDP_EPSILON_MIN");
    expect(panel()).toContain("LDP_EPSILON_MAX");
    expect(panel()).toContain("LDP_EPSILON_STEP");
    expect(panel()).not.toContain("[0.2, 0.5, 1.0, 2.0, 5.0].map((eps)");
  });

  it("每维 N=200 采样直方图：原始值刻度线 + 均值±SD + P(|噪声|>0.5)", () => {
    expect(panel()).toContain("每维噪声分布");
    expect(panel()).toContain("LDP_SAMPLE_COUNT");
    expect(panel()).toContain("sampleLdpDimension");
    expect(panel()).toContain("均值");
    expect(panel()).toContain("P(|噪声|>");
    expect(panel()).toContain("重新采样");
  });

  it("排序改用加噪向量：原始/加噪双榜单 + 名次变化标记", () => {
    expect(panel()).toContain("rankItemsWithPrivacy(noisyVector");
    expect(panel()).toContain("原始向量排序");
    expect(panel()).toContain("加噪向量排序");
    expect(panel()).toContain("名次变化");
    expect(panel()).toContain("rankChangeLabel");
  });

  it("强制诚实文案：演示用聚合，本页不上传任何向量；群体向量为写死示例", () => {
    expect(panel()).toContain(
      "演示用聚合——本页不上传任何向量；群体向量为写死示例；真实上报不存在",
    );
  });

  it("面板零网络请求：不含 fetch/axios/XMLHttpRequest", () => {
    expect(panel()).not.toContain("fetch(");
    expect(panel()).not.toContain("axios");
    expect(panel()).not.toContain("XMLHttpRequest");
  });

  it("lab-ldp 导出滑块常量与采样/名次变化工具", () => {
    expect(lib()).toContain("LDP_SAMPLE_COUNT = 200");
    expect(lib()).toContain("LDP_EPSILON_PRESETS");
    expect(lib()).toContain("export function sampleLdpDimension");
    expect(lib()).toContain("export function rankChangeLabel");
  });
});

describe("算法实验室 W1-3: 金库 KDF 参数公开 + 派生耗时 + 篡改拦截", () => {
  const panel = () =>
    overlayRead("src/components/algorithm-lab/vault-panel.tsx");
  const vault = () => overlayRead("src/lib/vault.ts");
  const labVault = () => overlayRead("src/lib/lab-vault.ts");

  it("vault.ts 公开导出 KDF 常量：PBKDF2 100_000 次 / SHA-256 / 256 位 / Salt 16 字节 / IV 12 字节", () => {
    expect(vault()).toContain("export const PBKDF2_ITERATIONS = 100_000");
    expect(vault()).toContain("export const PBKDF2_HASH = 'SHA-256'");
    expect(vault()).toContain("export const KEY_LENGTH_BITS = 256");
    expect(vault()).toContain("export const VAULT_SALT_LENGTH_BYTES = 16");
    expect(vault()).toContain("export const VAULT_IV_LENGTH_BYTES = 12");
    expect(vault()).toContain("export async function measureVaultDeriveMs");
  });

  it("面板展示 KDF 参数块与派生耗时，并说明密钥 extractable:false 不可导出", () => {
    expect(panel()).toContain("KDF 参数（公开常量）");
    expect(panel()).toContain("PBKDF2_HASH");
    expect(panel()).toContain("PBKDF2_ITERATIONS");
    expect(panel()).toContain("KEY_LENGTH_BITS");
    expect(panel()).toContain("VAULT_SALT_LENGTH_BYTES");
    expect(panel()).toContain("VAULT_IV_LENGTH_BYTES");
    expect(panel()).toContain("派生耗时");
    expect(panel()).toContain("measureVaultDeriveMs");
    expect(panel()).toContain("extractable:false");
  });

  it("Salt / IV / 密文全文展示，各带一枚复制按钮，复制后显示已复制", () => {
    expect(panel()).toContain("Salt");
    expect(panel()).toContain("hex，全文");
    expect(panel()).toContain("Ciphertext（Base64，全文）");
    expect(panel()).toContain('copiedField === "salt" ? "已复制" : "复制"');
    expect(panel()).toContain('copiedField === "iv" ? "已复制" : "复制"');
    expect(panel()).toContain(
      'copiedField === "ciphertext" ? "已复制" : "复制"',
    );
  });

  it("篡改密文一位按钮走 lab-vault 工具，拦截后提示认证标签不匹配且原文未改", () => {
    expect(panel()).toContain("篡改密文一位");
    expect(panel()).toContain("tamperCiphertextBase64");
    expect(panel()).toContain("tamperInfo");
    expect(panel()).toContain("认证标签不匹配");
    expect(panel()).toContain("原始密文包未被修改");
    expect(labVault()).toContain("export function tamperCiphertextBase64(");
  });

  it("面板只给本地演示入口：/favorites 与 /me/vault，不含一键上传与传云端", () => {
    expect(panel()).toContain('href="/favorites"');
    expect(panel()).toContain('href="/me/vault"');
    expect(panel()).toContain("本面板仅做本地演示，不会把密文传到云端金库。");
    expect(panel()).not.toContain("一键上传");
    expect(panel()).not.toContain("传云端");
    expect(panel()).not.toContain("slice(0, 36)");
  });

  it("B5：报错分栏渲染——加密侧报错在左栏按钮正下方，解密/篡改侧仍在右栏", () => {
    // 空密码点加密时“口令至少 6 位”只在右栏渲染，移动端单列下报错在按钮一屏之外；
    // 报错须按来源分栏：加密/复制侧归左栏、解密/篡改侧归右栏，互不串位。
    expect(panel()).toContain('vaultErrorSide === "encrypt"');
    expect(panel()).toContain('vaultErrorSide === "decrypt"');
    expect(panel()).toContain('reportVaultError("encrypt", "口令至少 6 位")');
    expect(panel()).toContain('reportVaultError("decrypt", "口令至少 6 位")');
    // 左栏报错块紧跟加密按钮之后（在 KDF 参数块之前），右栏报错块仍在篡改信息之后
    const encryptButtonAt = panel().indexOf("执行 AES-256-GCM 加密");
    const leftErrorAt = panel().indexOf('vaultErrorSide === "encrypt" && (');
    const kdfAt = panel().indexOf("KDF 参数（公开常量）");
    expect(encryptButtonAt).toBeGreaterThan(-1);
    expect(leftErrorAt).toBeGreaterThan(encryptButtonAt);
    expect(kdfAt).toBeGreaterThan(leftErrorAt);
  });

  it("复制走 lib/clipboard.ts 的 copyText，不直接摸 navigator.clipboard", () => {
    expect(panel()).toContain("copyText");
    expect(panel()).toContain('from "@/lib/clipboard"');
    expect(panel()).not.toContain("navigator.clipboard");
  });
});
describe("推测预渲染阈值同步（Wave B ①）", () => {
  // 上方 SpeculationPanel 与下方 TrajectoryLab 沙箱曾各持一份本地 state
  // （默认都是 0.82 / 0.45）：上方点 0.9，下方仍显示 0.82、规则代码不变，
  // 沙箱标题还谎称“统一 0.82”。两档阈值只许活在共享 hook 里，由壳分发。
  const shell = () => overlayRead("src/components/algorithm-lab.tsx");
  const speculation = () =>
    overlayRead("src/components/algorithm-lab/speculation-panel.tsx");
  const trajectory = () =>
    overlayRead("src/components/algorithm-lab/trajectory-lab.tsx");
  const hook = () => overlayRead("src/lib/use-speculation-thresholds.ts");

  it("两档阈值状态只活在共享 hook 里，壳一次调用、分发给两面板", () => {
    expect(hook()).toContain("export function useSpeculationThresholds");
    expect(hook()).toContain("useState(PRERENDER_CONFIDENCE_THRESHOLD)");
    expect(hook()).toContain("useState(PREFETCH_CONFIDENCE_THRESHOLD)");
    expect(shell()).toContain("useSpeculationThresholds()");
    expect(shell()).toContain(
      "<SpeculationPanel thresholds={speculationThresholds} />",
    );
    expect(shell()).toContain(
      "<TrajectoryLab thresholds={speculationThresholds} />",
    );
  });

  it("两面板不再各自持有阈值 state", () => {
    expect(speculation()).not.toContain(
      "useState<number>(PRERENDER_CONFIDENCE_THRESHOLD)",
    );
    expect(speculation()).not.toContain("useState<number>(0.45)");
    expect(trajectory()).not.toContain(
      "useState(PRERENDER_CONFIDENCE_THRESHOLD)",
    );
    expect(trajectory()).not.toContain(
      "useState(PREFETCH_CONFIDENCE_THRESHOLD)",
    );
  });

  it("沙箱标题不再谎称统一，改为显示当前值", () => {
    expect(trajectory()).not.toContain("统一 0.82");
    expect(trajectory()).toContain(
      "预渲染阈值（当前 {prerenderThreshold.toFixed(2)}）",
    );
  });
});
