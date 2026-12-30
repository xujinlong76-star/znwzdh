/**
 * user-playlists 写入失败与脏存量守卫。
 *
 * 缺陷：savePlaylists 丢弃 writeRaw 的布尔返回值——配额满/存储不可用时
 * writeRaw 返回 false 不抛错，代码仍更新内存缓存、广播成功事件，
 * toggleWatchLater 无条件报「已加入」；当页假显已保存，刷新后静默丢失。
 * 另：存量 JSON 裸断言为 UserPlaylist[]，缺 items / null 条目会让
 * isItemInPlaylist 等抛 TypeError，非数组存量回落默认表后下一次写入
 * 还会整表覆盖仍可恢复的有效播单。
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlaylist,
  getUserPlaylists,
  invalidatePlaylistsCache,
  isInWatchLater,
  toggleWatchLater,
  WATCH_LATER_ID,
} from "@/lib/user-playlists";
import type { NavigationSubItem } from "@/types/navigation";

const STORAGE_KEY = "devops_user_video_playlists_v1";

class MockStorage implements Storage {
  private store: Record<string, string> = {};
  failSet = false;
  get length() {
    return Object.keys(this.store).length;
  }
  clear() {
    this.store = {};
    this.failSet = false;
  }
  getItem(key: string) {
    return this.store[key] || null;
  }
  key(index: number) {
    return Object.keys(this.store)[index] || null;
  }
  removeItem(key: string) {
    delete this.store[key];
  }
  setItem(key: string, value: string) {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.store[key] = String(value);
  }
}

const mockStorage = new MockStorage();
const item: NavigationSubItem = {
  id: "v-item-1",
  title: "Vue 3 实战",
  href: "https://example.com/1",
  enabled: true,
};

beforeEach(() => {
  mockStorage.clear();
  invalidatePlaylistsCache();
  (globalThis as { localStorage?: Storage }).localStorage = mockStorage;
});

describe("user-playlists 写入失败不报假成功", () => {
  it("配额满时 toggle 返回实际成员态（未加入），刷新后不假显", () => {
    expect(getUserPlaylists().some((p) => p.id === WATCH_LATER_ID)).toBe(true);
    mockStorage.failSet = true;
    expect(toggleWatchLater(item)).toBe(false);
    expect(isInWatchLater(item.id)).toBe(false);
    expect(createPlaylist("新播单")).toBeNull();
  });

  it("配额满时移除失败仍报在表中，不假报已移除", () => {
    expect(toggleWatchLater(item)).toBe(true);
    mockStorage.failSet = true;
    expect(toggleWatchLater(item)).toBe(true);
    expect(isInWatchLater(item.id)).toBe(true);
  });

  it("正常写入 toggle 仍准确切换（回归）", () => {
    expect(toggleWatchLater(item)).toBe(true);
    expect(isInWatchLater(item.id)).toBe(true);
    expect(toggleWatchLater(item)).toBe(false);
    expect(isInWatchLater(item.id)).toBe(false);
  });
});

describe("user-playlists 脏存量清洗", () => {
  it("缺 items / null 条目不崩，有效播单保留", () => {
    mockStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        null,
        { id: WATCH_LATER_ID, title: "稍后再看" },
        {
          id: "custom-1",
          title: "我的课",
          items: [{ id: "v-9", title: "课", href: "https://example.com/9" }, null, { title: "无 id" }],
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ]),
    );
    const lists = getUserPlaylists();
    expect(lists.map((p) => p.id)).toEqual([WATCH_LATER_ID, "custom-1"]);
    expect(lists[0]!.items).toEqual([]);
    expect(lists[1]!.items.map((i) => i.id)).toEqual(["v-9"]);
    expect(isInWatchLater("v-9")).toBe(false);
    expect(toggleWatchLater(item)).toBe(true);
    // 下一次成功写入保留有效播单，不整表覆盖
    invalidatePlaylistsCache();
    expect(getUserPlaylists().some((p) => p.id === "custom-1")).toBe(true);
  });

  it("非数组存量回落默认表且读取不覆盖原存量", () => {
    mockStorage.setItem(STORAGE_KEY, JSON.stringify({ items: [] }));
    const lists = getUserPlaylists();
    expect(lists.some((p) => p.id === WATCH_LATER_ID)).toBe(true);
    expect(mockStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify({ items: [] }));
  });
});
