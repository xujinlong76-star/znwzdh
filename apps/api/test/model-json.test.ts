import { describe, expect, it } from "vitest";
import { parseModelJson } from "../src/model-json.ts";

describe("parseModelJson 模型 JSON 容错解析", () => {
  it("纯 JSON 直接解析", () => {
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("剥离代码围栏与前后说明文字", () => {
    expect(parseModelJson('好的，这是结果：\n```json\n{"a":1}\n```\n希望有帮助')).toEqual({ a: 1 });
  });

  it("未闭合代码围栏（截断围栏）仍可解析", () => {
    expect(parseModelJson('```json\n{"a":1}')).toEqual({ a: 1 });
  });

  it("思考过程里的大括号不污染正文 JSON", () => {
    const text = '<think>先想结构 {manifest:{}} 再输出</think>{"manifest":{"name":"x"}}';
    expect(parseModelJson(text)).toEqual({ manifest: { name: "x" } });
  });

  it("说明文字含示例大括号时取真正的 JSON 对象", () => {
    const text = '格式如 {字段:值}，实际输出：{"manifest":{"name":"y","sites":[]}} 完毕';
    expect(parseModelJson(text)).toEqual({ manifest: { name: "y", sites: [] } });
  });

  it("修复尾随逗号与注释", () => {
    expect(parseModelJson('{"a":1, // 注释\n"b":[1,2,],}')).toEqual({ a: 1, b: [1, 2] });
  });

  it("修复字符串内未转义换行与控制字符", () => {
    expect(parseModelJson('{"description":"第一行\n第二行"}')).toEqual({
      description: "第一行\n第二行",
    });
  });

  it("截断 JSON 补齐闭合（字符串与括号未闭合）", () => {
    const truncated = '{"manifest":{"name":"工具箱","payload":{"sites":[{"title":"GitHub","url":"https://github.com"}]';
    expect(parseModelJson(truncated)).toEqual({
      manifest: {
        name: "工具箱",
        payload: { sites: [{ title: "GitHub", url: "https://github.com" }] },
      },
    });
  });

  it("完全无 JSON 时抛错", () => {
    expect(() => parseModelJson("抱歉，我无法生成")).toThrow();
  });
});
