/**
 * ReDoS 回归：llm.ts 末尾斜杠剥离（CodeQL js/polynomial-redos #143/#144/#145）。
 *
 * 原实现三处共用 `baseUrl.replace(/\/+$/, "")`。该正则的量词 `+` 与行尾锚点
 * `$` 组合后，对「N 个 `/` 后接一个非 `/` 字符」的输入要在每个起始位置回溯
 * 量词长度，总步数 O(N²)——本机实测 N=5000 时 65ms、N=40000 时 1815ms
 * （翻倍输入、耗时翻 4 倍），N=1,000,000 时约 11 分钟，单次恶意 baseUrl
 * 即可拖垮 Node 事件循环。现改为倒序单遍扫描 `stripTrailingSlashes`
 *（O(n)，无回溯），并在入口 `normalizeBaseUrl` 加 2048 字符长度上限。
 *
 * 注意：本文件故意不出现旧正则字面量（用硬编码期望值作等价性 oracle），
 * 避免测试本身再被同一 CodeQL 规则扫出。
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  chatCompletionsUrl,
  createVideoTask,
  generateImage,
  isUpstreamCancelNotice,
  LlmError,
  MAX_BASE_URL_LENGTH,
  normalizeBaseUrl,
  pollVideoTask,
  stripTrailingSlashes,
} from "../src/llm.ts";

// 连接级 SSRF 重写后，LLM 出口在调用注入的 fetchImpl 之前先经
// `assertLlmEndpoint` → `resolveAndCheck` 做真实 DNS 解析（packages/ai/src/llm.ts:433）。
// 用例里的 `https://api.example.com`、`https://media.example.com` 在本机/无外网环境
// 解析不了，会在桩 fetch 生效前就抛 LlmError("ssrf")——这不是被测行为，属测试债。
// 仿 ssrf-policy.test.ts 的受控 DNS 桩：把这些主机名钉成公网 IP，让门禁通过，
// 从而使真正被测的「多尾斜杠 endpoint 拼接」走得到 fetchImpl。其余主机名照常解析。
vi.mock("node:dns/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns/promises")>();
  const controlled = new Map<string, Array<{ address: string; family: number }>>([
    ["api.example.com", [{ address: "93.184.216.34", family: 4 }]],
    ["media.example.com", [{ address: "93.184.216.35", family: 4 }]],
  ]);
  return {
    ...actual,
    lookup: (hostname: string, options?: unknown) => {
      const answer = controlled.get(hostname);
      if (answer) return Promise.resolve(answer);
      return actual.lookup(hostname, options as never);
    },
  };
});

// mock 卫生（mock-hygiene 门禁）：isolate:false 下 vi.mock 跨文件驻留 worker 模块缓存，
// 不清理会把 node:dns 桩带给后续测试文件（同 ai.test.ts / ssrf-policy.test.ts 的做法）。
afterAll(() => {
  vi.resetModules();
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** 构造按调用顺序返回固定响应的 fetchImpl，并记录每次调用 */
function sequencedFetch(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next as Response;
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

describe("stripTrailingSlashes：与旧正则逐字符等价", () => {
  it("边界用例输出与原 /\\/+$/ 一致", () => {
    const cases: Array<[input: string, expected: string]> = [
      ["https://api.example.com/v1", "https://api.example.com/v1"],
      ["https://api.example.com/v1/", "https://api.example.com/v1"],
      ["https://api.example.com/v1///", "https://api.example.com/v1"],
      ["///", ""],
      ["", ""],
      ["/", ""],
      ["a/b/c", "a/b/c"],
      ["a//b", "a//b"],
      ["a/", "a"],
      ["https://api.example.com/v1/chat/completions", "https://api.example.com/v1/chat/completions"],
    ];
    for (const [input, expected] of cases) {
      expect(stripTrailingSlashes(input)).toBe(expected);
    }
  });
});

describe("ReDoS 对抗：恶意串现快速完成", () => {
  it("3 万个 / 后接非 /：线性扫描瞬时完成（旧正则 N=20000 时已 891ms）", () => {
    const adversarial = "https://api.example.com/" + "/".repeat(30000) + "a";
    const start = Date.now();
    const out = stripTrailingSlashes(adversarial);
    const elapsed = Date.now() - start;
    // 末尾不是 /，原样返回；旧正则会在此处做 O(N²) 回溯，vitest 默认 5s 超时会直接失败
    expect(out).toBe(adversarial);
    expect(elapsed).toBeLessThan(1000);
  });

  it("3 万个纯 /：瞬时剥离为空串", () => {
    const start = Date.now();
    expect(stripTrailingSlashes("/".repeat(30000))).toBe("");
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("normalizeBaseUrl 对超长恶意串直接抛 config 错，不进入后续流程", () => {
    const adversarial = "https://api.example.com/" + "/".repeat(30000) + "a";
    let caught: unknown;
    try {
      normalizeBaseUrl(adversarial);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(LlmError);
    expect((caught as LlmError).code).toBe("config");
  });
});

describe("normalizeBaseUrl 长度上限", () => {
  it(`恰好 ${MAX_BASE_URL_LENGTH} 字符通过，超出 1 字符抛 config`, () => {
    const prefix = "https://api.example.com/";
    const atLimit = prefix + "a".repeat(MAX_BASE_URL_LENGTH - prefix.length);
    expect(atLimit.length).toBe(MAX_BASE_URL_LENGTH);
    expect(normalizeBaseUrl(atLimit)).toBe(atLimit);
    const overLimit = prefix + "a".repeat(MAX_BASE_URL_LENGTH - prefix.length + 1);
    expect(() => normalizeBaseUrl(overLimit)).toThrowError(LlmError);
    try {
      normalizeBaseUrl(overLimit);
      expect.unreachable();
    } catch (err) {
      expect((err as LlmError).code).toBe("config");
    }
  });
});

describe("行为不变：三处被告函数的 endpoint 拼接", () => {
  it("generateImage：多尾斜杠 baseUrl 仍拼出同一终点", async () => {
    const { fetchImpl, calls } = sequencedFetch([
      jsonResponse(200, { data: [{ url: "https://img.example.com/1.png" }] }),
    ]);
    await generateImage({
      prompt: "a cat",
      apiKey: "k1",
      baseUrl: "https://api.example.com/v1///",
      model: "img-model",
      fetchImpl,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.example.com/v1/images/generations");
  });

  it("createVideoTask：多尾斜杠 baseUrl 仍拼出同一终点", async () => {
    const { fetchImpl, calls } = sequencedFetch([
      jsonResponse(200, { task_id: "t-1", url: "https://vid.example.com/1.mp4" }),
    ]);
    await createVideoTask({
      prompt: "cat video",
      apiKey: "k1",
      baseUrl: "https://api.example.com/v1//",
      model: "vid-model",
      fetchImpl,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.example.com/v1/videos");
  });

  it("pollVideoTask：尾斜杠 baseUrl 仍拼出同一轮询地址", async () => {
    const { fetchImpl, calls } = sequencedFetch([
      jsonResponse(200, { status: "completed", url: "https://v/9.mp4" }),
    ]);
    await pollVideoTask({
      taskId: "t-1",
      apiKey: "k1",
      baseUrl: "https://media.example.com/poll/",
      model: "vid-model",
      fetchImpl,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      "https://media.example.com/poll?video_id=t-1&model_name=vid-model",
    );
  });

  it("chatCompletionsUrl：既有归一化行为不变", () => {
    expect(chatCompletionsUrl("https://api.example.com/v1")).toBe(
      "https://api.example.com/v1/chat/completions",
    );
    expect(chatCompletionsUrl("https://api.example.com/v1/")).toBe(
      "https://api.example.com/v1/chat/completions",
    );
    expect(chatCompletionsUrl("https://api.example.com/v1/chat/completions")).toBe(
      "https://api.example.com/v1/chat/completions",
    );
  });

  it("超长 baseUrl 的媒体调用直接报 config，不发起请求", async () => {
    const { fetchImpl } = sequencedFetch([]);
    const evil = "https://api.example.com/" + "/".repeat(3000);
    await expect(
      generateImage({ prompt: "x", apiKey: "k1", baseUrl: evil, model: "m", fetchImpl }),
    ).rejects.toMatchObject({ code: "config" });
    await expect(
      createVideoTask({ prompt: "x", apiKey: "k1", baseUrl: evil, model: "m", fetchImpl }),
    ).rejects.toMatchObject({ code: "config" });
    await expect(
      pollVideoTask({ taskId: "t", apiKey: "k1", baseUrl: evil, model: "m", fetchImpl }),
    ).rejects.toMatchObject({ code: "config" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

// CodeQL js/polynomial-redos（PR #604 注解 client.ts:68）：取消提示判定原用
// 带 `+$` 的尾部剥离正则，对「长串 \t 后接非空白字符」的模型输出 O(N²)
// 回溯。现为倒序单遍扫描；以下用例以硬编码期望值作等价性 oracle。
describe("isUpstreamCancelNotice：与旧尾部剥离正则逐字符等价", () => {
  it("提示词本体与尾部标点/空白组合的判定不变", () => {
    const cases: Array<[input: string, expected: boolean]> = [
      ["用户已取消", true],
      ["用户已取消。", true],
      ["用户已取消！", true],
      ["用户已取消？！", true],
      ["  用户已取消  ", true],
      ["用户已取消 ! ", true],
      ["User Cancelled", true],
      ["request canceled...", true],
      ["operation cancelled。！？", true],
      ["用户已取消了", false],
      ["用户取消了请求", false],
      ["cancelled by user!", true],
      ["cancelled by users", false],
      ["", false],
      ["   ", false],
      ["。", false],
      ["好的，用户已取消", false],
      ["用户已取消\n请重试", false],
    ];
    for (const [input, expected] of cases) {
      expect(isUpstreamCancelNotice(input)).toBe(expected);
    }
  });

  it("对抗串：长串 \\t 后接非空白字符线性完成（旧正则在此 O(N²) 回溯）", () => {
    const adversarial = "a" + "\t".repeat(30000) + "x";
    const start = Date.now();
    expect(isUpstreamCancelNotice(adversarial)).toBe(false);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("对抗串：提示词后接 3 万个标点仍判为取消提示且瞬时完成", () => {
    const start = Date.now();
    expect(isUpstreamCancelNotice("用户已取消" + "!".repeat(30000))).toBe(true);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
