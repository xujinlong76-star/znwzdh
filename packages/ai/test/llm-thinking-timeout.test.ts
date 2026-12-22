import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_REQUEST_TIMEOUT_MS, llmGuardOptions, timeoutSignal } from "../src/llm/http.ts";
import {
  LlmError,
  THINKING_TIMEOUT_FLOOR_MS,
  chatCompletion,
  chatStream,
  resolveRequestTimeout,
  resetLlmCapabilityCache,
  type LlmProvider,
} from "../src/llm.ts";

const BASE = "http://127.0.0.1:9/v1";

function provider(over: Partial<LlmProvider> = {}): LlmProvider {
  return {
    baseUrl: BASE,
    model: "timeout-test-model",
    apiKey: "sk-test-1234567890",
    allowPrivateNetwork: true,
    timeoutMs: 100,
    ...over,
  };
}

function okBody(content: string) {
  return {
    model: "timeout-test-model",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  };
}

/** 延迟 delayMs 才回包，并在 abort 时像真实 fetch 一样拒绝（超时/取消都必须能被观察到） */
function slowFetch(delayMs: number, make: () => Response): typeof fetch {
  return async (_input: unknown, init?: RequestInit) => {
    await new Promise<void>((resolve, reject) => {
      const signal = init?.signal ?? null;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException("This operation was aborted", "AbortError"));
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, delayMs);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
    return make();
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function sseResponse(text: string): Response {
  return new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const SSE_OK = 'data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n';
const MESSAGES = [{ role: "user" as const, content: "hi" }];

afterEach(() => {
  resetLlmCapabilityCache();
});

describe("resolveRequestTimeout：思考态放宽只让位于「有人真填过的超时」", () => {
  it("(a) 未显式配置 ⇒ 思考态抬到内置下限", () => {
    expect(resolveRequestTimeout({ timeoutMs: 20_000 }, true)).toBe(THINKING_TIMEOUT_FLOOR_MS);
    expect(resolveRequestTimeout({ timeoutMs: 20_000, timeoutMsExplicit: false }, true)).toBe(60_000);
  });

  it("(b) 显式 25s ⇒ 一字不改用 25s，管理面板的数字不是装饰", () => {
    expect(resolveRequestTimeout({ timeoutMs: 25_000, timeoutMsExplicit: true }, true)).toBe(25_000);
    // 收紧到比下限更大也要照配置（不能被 max 反向放宽）
    expect(resolveRequestTimeout({ timeoutMs: 90_000, timeoutMsExplicit: true }, true)).toBe(90_000);
  });

  it("(c) 没下发思维链 ⇒ 原值，与显式性无关", () => {
    expect(resolveRequestTimeout({ timeoutMs: 20_000 }, false)).toBe(20_000);
    expect(resolveRequestTimeout({ timeoutMs: 25_000, timeoutMsExplicit: true }, false)).toBe(25_000);
  });

  it("内置下限是 60s：低于它的显式值同样不再被抬高", () => {
    expect(THINKING_TIMEOUT_FLOOR_MS).toBe(60_000);
    expect(resolveRequestTimeout({ timeoutMs: 30_000, timeoutMsExplicit: true }, true)).toBe(30_000);
  });

  it("缺省/非正数超时回落到内置 20s，再按思考态决定是否放宽", () => {
    expect(resolveRequestTimeout({ timeoutMs: 0 }, true)).toBe(THINKING_TIMEOUT_FLOOR_MS);
    expect(resolveRequestTimeout({ timeoutMs: 0, timeoutMsExplicit: true }, false)).toBe(20_000);
  });
});

describe("非流式调用点：显式性真的参与超时", () => {
  it("显式 100ms 且回包要 400ms ⇒ 按 100ms 失败（不再被抬到 60s）", async () => {
    const startedAt = Date.now();
    const err = await chatCompletion(provider({ timeoutMsExplicit: true }), {
      messages: MESSAGES,
      thinking: true,
      fetchImpl: slowFetch(400, () => jsonResponse(okBody("不该到达"))),
    }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).code).toBe("timeout");
    expect((err as Error).message).toContain("（100ms）");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("同一个 100ms、没显式配置 ⇒ 思考态仍在 60s 下限内等到回包（保住实测的长推理成功）", async () => {
    const result = await chatCompletion(provider(), {
      messages: MESSAGES,
      thinking: true,
      fetchImpl: slowFetch(400, () => jsonResponse(okBody("思考后的回答"))),
    });
    expect(result.content).toBe("思考后的回答");
  });

  it("关掉思考 ⇒ 显式与否都按配置值，100ms 就失败", async () => {
    for (const explicit of [true, false]) {
      const err = await chatCompletion(provider({ timeoutMsExplicit: explicit }), {
        messages: MESSAGES,
        thinking: false,
        fetchImpl: slowFetch(400, () => jsonResponse(okBody("不该到达"))),
      }).catch((e) => e);
      expect((err as LlmError).code, `explicit=${String(explicit)}`).toBe("timeout");
      expect((err as Error).message).toContain("（100ms）");
    }
  });
});

describe("流式调用点：与非流式同口径", () => {
  async function drain(explicit: boolean | undefined) {
    const events: string[] = [];
    let error: unknown = null;
    try {
      for await (const e of chatStream(provider({ timeoutMsExplicit: explicit }), {
        messages: MESSAGES,
        thinking: true,
        fetchImpl: slowFetch(400, () => sseResponse(SSE_OK)),
      })) {
        if (e.type === "delta") events.push(e.text);
      }
    } catch (err) {
      error = err;
    }
    return { text: events.join(""), error };
  }

  it("显式 100ms ⇒ 流式也按 100ms 报超时", async () => {
    const { text, error } = await drain(true);
    expect(text).toBe("");
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).code).toBe("timeout");
    expect((error as Error).message).toContain("流式调用超时（100ms）");
  });

  it("未显式配置 ⇒ 思考态放宽后流式照常产出正文", async () => {
    const { text, error } = await drain(undefined);
    expect(error).toBe(null);
    expect(text).toBe("好");
  });
});

// CodeQL js/resource-exhaustion（PR #604 注解 http.ts:340）：timeoutMs 来自
// provider 配置，不钳制时天文数字能把定时器与在途连接钉住数周。
describe("timeoutSignal：配置时长不直达定时器", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("超上限的时长钳到 MAX_REQUEST_TIMEOUT_MS，到点才超时", () => {
    vi.useFakeTimers();
    const gate = timeoutSignal(10 ** 12);
    vi.advanceTimersByTime(MAX_REQUEST_TIMEOUT_MS - 1);
    expect(gate.timedOut()).toBe(false);
    expect(gate.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(gate.timedOut()).toBe(true);
    expect(gate.signal.aborted).toBe(true);
    gate.cleanup();
  });

  it("正常时长原样生效（钳制不改变正常配置）", () => {
    vi.useFakeTimers();
    const gate = timeoutSignal(250);
    vi.advanceTimersByTime(249);
    expect(gate.timedOut()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(gate.timedOut()).toBe(true);
    gate.cleanup();
  });

  it("非有限/负数按立即超时处理（与 setTimeout 既有语义一致）", () => {
    vi.useFakeTimers();
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      const gate = timeoutSignal(bad);
      vi.advanceTimersByTime(0);
      expect(gate.timedOut()).toBe(true);
      gate.cleanup();
    }
  });

  it("边界：恰等于上限原样生效、超上限 1ms 也钳回、小数向下取整", () => {
    vi.useFakeTimers();
    const atMax = timeoutSignal(MAX_REQUEST_TIMEOUT_MS);
    vi.advanceTimersByTime(MAX_REQUEST_TIMEOUT_MS - 1);
    expect(atMax.timedOut()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(atMax.timedOut()).toBe(true);
    atMax.cleanup();

    const overByOne = timeoutSignal(MAX_REQUEST_TIMEOUT_MS + 1);
    vi.advanceTimersByTime(MAX_REQUEST_TIMEOUT_MS);
    expect(overByOne.timedOut()).toBe(true);
    overByOne.cleanup();

    const fractional = timeoutSignal(250.9);
    vi.advanceTimersByTime(249);
    expect(fractional.timedOut()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(fractional.timedOut()).toBe(true);
    fractional.cleanup();
  });

  // PR #604 新一轮 CodeQL（check-run 149406753153）仍报 http.ts 定时器资源耗尽：
  // 上一轮的 `if (x > MAX) x = MAX` 重赋值钳制行为正确，但 CodeQL 2.20.2 起
  // 不再把重赋值与 Math.min 认作 UpperBoundsCheckSanitizerGuard（github/codeql
  // #22848/#23219），只认条件表达式、早退与守卫分支内使用。本守卫钉住源码形态，
  // 防止有人把钳制改回 CodeQL 不认的写法、让告警无声复活。
  it("源码守卫：钳制必须是 CodeQL 认账的条件表达式形态", () => {
    const httpSrc = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../src/llm/http.ts"),
      "utf8",
    );
    expect(httpSrc).toContain("flooredTimeoutMs > MAX_REQUEST_TIMEOUT_MS ? MAX_REQUEST_TIMEOUT_MS : flooredTimeoutMs");
    expect(httpSrc).not.toMatch(/if \(boundedTimeoutMs > MAX_REQUEST_TIMEOUT_MS\) boundedTimeoutMs =/);
    expect(httpSrc).not.toMatch(/Math\.min\(MAX_REQUEST_TIMEOUT_MS/);
  });
});

describe("llmGuardOptions 超时透传（safeFetch 10s 默认不得截断 LLM 预算）", () => {
  it("非流式：调用方预算原样进 safeFetch timeoutMs，DNS 单独钳 10s", () => {
    const o = llmGuardOptions({ method: "POST" }, false, false, 60_000);
    expect(o.timeoutMs).toBe(60_000);
    expect(o.dnsTimeoutMs).toBe(10_000);
  });
  it("非流式未传预算时回退守卫默认 10s", () => {
    expect(llmGuardOptions({ method: "POST" }, false, false).timeoutMs).toBe(10_000);
    expect(llmGuardOptions({ method: "POST" }, false, false, 0).timeoutMs).toBe(10_000);
  });
  it("流式不设总时限（仅 signal 控制），DNS 仍钳 10s", () => {
    const o = llmGuardOptions({ method: "POST" }, false, true, 60_000);
    expect("timeoutMs" in o).toBe(false);
    expect(o.dnsTimeoutMs).toBe(10_000);
  });
});
