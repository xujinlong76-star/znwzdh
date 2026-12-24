/**
 * G6 标题/hotLabel 上限 parity（线137 brief）：采集层 finish() 与仓储层
 * 写入纵深各一份常量，数值必须相等防漂移。新增即绿（锁未来，非旧错）。
 */
import { describe, expect, it } from "vitest";
import {
  HOTLIST_LABEL_MAX_CODEPOINTS as API_LABEL_MAX,
  HOTLIST_TITLE_MAX_CODEPOINTS as API_TITLE_MAX,
} from "../src/hotlist/sources.ts";
import {
  HOTLIST_LABEL_MAX_CODEPOINTS as STORE_LABEL_MAX,
  HOTLIST_TITLE_MAX_CODEPOINTS as STORE_TITLE_MAX,
} from "../../../packages/store/src/repository/hotlist.ts";

describe("G6 热榜截断上限 parity", () => {
  it("api/store 标题 200、hotLabel 32 数值相等", () => {
    expect(API_TITLE_MAX).toBe(200);
    expect(STORE_TITLE_MAX).toBe(API_TITLE_MAX);
    expect(API_LABEL_MAX).toBe(32);
    expect(STORE_LABEL_MAX).toBe(API_LABEL_MAX);
  });
});
