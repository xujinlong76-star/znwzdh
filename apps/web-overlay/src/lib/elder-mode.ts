/**
 * 长辈模式（完整版）：一键适老，不只是大字。
 *
 * 此前只有大字模式（三档字号 + 特大字档隐藏连胜条），没有独立的长辈模式
 * 入口与整套适老流程。本模块把散落的适老行为收成一个开关：
 *   1. 特大字（经 lib/font-size 置 20px，xlarge 档）；
 *   2. 宽松间距（<html data-elder-mode="on">，globals.css 按 spacious 同值
 *      覆盖密度变量，不碰用户存的密度偏好，关闭即还原）；
 *   3. 44px 最小触控目标（同上，CSS 限定主内容与导航内的控件）；
 *   4. 切换时发事件，让监听字号/适老状态的组件在不刷新页面的情况下即时重判。
 *
 * 只存本机 localStorage（与字号、密度同一纪律，不进账号同步）：
 * 开启时记住此前的字号档，关闭时还原——不开长辈模式的人不受任何影响。
 * 例外：长辈模式开着时用户经字号入口（工具栏 / 设置页）手动改档，
 * 只写字号存储键，不会更新这里记下的开启前档位；关闭时若仍照旧还原，
 * 会把这次手动改档悄悄丢掉。因此关闭时以「当前档」为准：当前档已不是
 * 特大字，说明开着期间被手动改过，就保留当前档；仍是特大字才还原
 * 开启前记住的档（手动改成特大字与「没改过」无法区分，是已知局限）。
 * 水合前由内联脚本先落值防闪烁（与 font-size / density 同款做法）。
 */

import {
  FONT_SIZE_LABEL,
  FONT_SIZE_PX,
  FONT_SIZE_STORAGE_KEY,
  applyFontSizeLevel,
  loadFontSizeLevel,
  parseFontSizeLevel,
  type FontSizeLevel,
} from './font-size'
import { getBrowserStorage, prepaintRead, readRaw, writeRaw } from './browser-storage'


export const ELDER_MODE_STORAGE_KEY = 'navhub.elderMode.v1'

export const ELDER_MODE_CHANGED_EVENT = 'navhub:elder-mode-changed'

interface ElderModeRecord {
  on: boolean
  /** 开启前用户的字号档，关闭时还原；缺失按 standard 计 */
  prevFontSize?: FontSizeLevel
}

// 解析本机存的长辈模式记录：兼容旧版布尔字符串，解析失败时按布尔字符串再认一次
function parseRecord(raw: string | null): ElderModeRecord {
  if (!raw) return { on: false }
  try {
    const parsed = JSON.parse(raw) as Partial<ElderModeRecord> | boolean
    // 旧版只存过布尔字符串：JSON.parse('true') 成功但 parsed 是布尔值不是
    // 对象，不加这支判断会走到 parsed.on === undefined → 误判为关闭。
    if (typeof parsed === 'boolean') return { on: parsed }
    return {
      on: parsed.on === true,
      prevFontSize:
        typeof parsed.prevFontSize === 'string'
          ? parseFontSizeLevel(parsed.prevFontSize)
          : undefined,
    }
  } catch {
    // 旧版只存过布尔字符串时也认
    return { on: raw === 'true' }
  }
}

// 读长辈模式开关：存储为空或异常时返回 false，不抛错
export function loadElderMode(storage: Storage | null): boolean {
  if (!storage) return false
  try {
    return parseRecord(readRaw(ELDER_MODE_STORAGE_KEY, storage)).on
  } catch {
    return false
  }
}

// 读长辈模式完整记录（含恢复用字号）：存储为空或异常时返回关闭态
function readRecord(storage: Storage | null): ElderModeRecord {
  if (!storage) return { on: false }
  try {
    return parseRecord(readRaw(ELDER_MODE_STORAGE_KEY, storage))
  } catch {
    return { on: false }
  }
}

// 写长辈模式记录到本机存储：写失败时本次会话内仍生效
function writeRecord(storage: Storage | null, record: ElderModeRecord): void {
  if (!storage) return
  try {
    writeRaw(ELDER_MODE_STORAGE_KEY, JSON.stringify(record), storage)
  } catch {
    /* 写不进本机存储时本次会话内仍生效 */
  }
}

/** 把开关落到 <html>：属性供 CSS 挂钩，字号走 font-size 的同一份档位表 */
export function applyElderMode(on: boolean, root: HTMLElement | null): void {
  if (!root) return
  if (on) {
    root.setAttribute('data-elder-mode', 'on')
    applyFontSizeLevel('xlarge', root)
  } else {
    root.removeAttribute('data-elder-mode')
  }
}

/**
 * 切换长辈模式并持久化。开启：记住当前字号、置特大字（已开着时重复开启
 * 不覆盖记住的档位，避免把特大字本身记成「开启前档位」）；关闭：还原
 * 记住的字号（没记住过就回标准档），但开着期间用户手动改过字号时以
 * 当前档为准（见文件头注释），不让关闭动作丢掉那次手动改档。
 * 调用后发事件，监听者即时重判。
 */
export function setElderMode(on: boolean, storage: Storage | null = null): boolean {
  const store = storage ?? (typeof window !== 'undefined' ? getBrowserStorage() : null)
  const prev = readRecord(store)
  if (on) {
    // 已开着时重复开启：当前档就是特大字，照旧记会把 prevFontSize 写成
    // 'xlarge'，之后关闭就再也回不到真正的开启前档位。
    const prevFontSize = prev.on && prev.prevFontSize ? prev.prevFontSize : loadFontSizeLevel(store)
    writeRecord(store, { on: true, prevFontSize })
    try {
      writeRaw(FONT_SIZE_STORAGE_KEY, 'xlarge', store)
    } catch {
      /* 见 writeRecord */
    }
    applyElderMode(true, typeof document !== 'undefined' ? document.documentElement : null)
  } else {
    // 手动改档检测：长辈模式只把字号置为特大字，当前档不是特大字，
    // 说明开着期间用户经字号入口手动改过档——保留当前档，不还原旧值。
    const current = loadFontSizeLevel(store)
    const restore = current !== 'xlarge' ? current : (prev.prevFontSize ?? 'standard')
    writeRecord(store, { on: false, prevFontSize: restore })
    try {
      writeRaw(FONT_SIZE_STORAGE_KEY, restore, store)
    } catch {
      /* 见 writeRecord */
    }
    applyElderMode(false, typeof document !== 'undefined' ? document.documentElement : null)
    applyFontSizeLevel(restore, typeof document !== 'undefined' ? document.documentElement : null)
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ELDER_MODE_CHANGED_EVENT, { detail: { on } }))
  }
  return on
}

/** 水合前内联脚本：只含编译期常量（存储键 + 特大字档 px），无外部输入 */
export const ELDER_MODE_PREPAINT_SCRIPT = [
  '(function(){',
  'try{',
  `var raw=${prepaintRead(ELDER_MODE_STORAGE_KEY)};`,
  'var on=false;',
  // 与 parseRecord 同口径：旧版布尔字符串 'true' 的 JSON.parse 不抛错，
  // 须补布尔分支；对象记录只认 on===true，truthy 脏值不算开启。
  'try{var v=JSON.parse(raw);on=(typeof v==="boolean")?v:!!(v&&v.on===true);}catch(e){on=raw===\'true\';}',
  'if(on){',
  `document.documentElement.style.fontSize=${JSON.stringify(FONT_SIZE_PX.xlarge)}+"px";`,
  `document.documentElement.dataset.fontSize=${JSON.stringify('xlarge')};`,
  `document.documentElement.setAttribute("data-elder-mode","on");`,
  '}',
  '}catch(e){}',
  '})();',
].join('')

/** 开关文案的唯一出处：工具栏按钮与无障碍标签共用 */
export const ELDER_MODE_LABEL = {
  on: '长辈模式已开启',
  off: '长辈模式',
  hint: `一键适老：${FONT_SIZE_LABEL.xlarge}（20px）+ 宽松间距 + 44px 触控目标，关闭后恢复之前的字号；期间手动改过的字号会保留`,
} as const
