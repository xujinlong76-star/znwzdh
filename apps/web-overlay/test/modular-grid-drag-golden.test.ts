/**
 * §4.2 模块化画布拖拽金标：RGL 路径与 sortable 路径落盘顺序等价。
 *
 * 旧路径：widgetsToGrid 按顺序流式派生 (x,y) → RGL 拖拽后
 * applyGridLayoutToWidgets 按 (y,x) 折回顺序写盘。
 * 新路径：CSS grid 按顺序渲染 → sortable 松手按索引移动
 * （applyIndexMove 语义，reorderWidgets 同实现）写盘。
 *
 * 等价口径：同一最终落位索引 k 下，两条路径写回的顺序逐字一致。
 * 证明分两层：
 *  1. 往返稳定性：任意顺序+尺寸组合，widgetsToGrid 派生布局再按
 *     (y,x) 折回，顺序不变（流式派生是 (y,x) 序的固定点）——
 *     所以「新顺序」经旧路径折回仍是新顺序；
 *  2. 索引移动：sortable 的 from→to 与旧路径「把组件放到第 to 槽位
 *     后按 (y,x) 折回」结果一致（多步序列同理）。
 * 指针位置→最终索引的判定两套库同为中点口径（RGL 以组件中心越过
 * 目标行列判定、sortable 以碰撞+投影判定），真实拖拽由 CDP 验收另行覆盖。
 */
import { describe, expect, it } from 'vitest'
import {
  applyGridLayoutToWidgets,
  widgetsToGrid,
  type WidgetGridInput,
} from '../src/lib/modular/grid-layout'
import { applyIndexMove } from '../src/app/admin/navigation/components/AdminSortableList'

interface W extends WidgetGridInput {
  id: string
}

const w = (id: string, colSpan = 3, rowSpan = 1): W => ({ id, colSpan, rowSpan })

/** 旧路径折回：顺序 → 流式布局 → (y,x) 折回顺序 */
function rglFoldBack(widgets: W[], cols = 12): string[] {
  return applyGridLayoutToWidgets(widgets, widgetsToGrid(widgets, cols), cols).map((x) => x.id)
}

describe('模块化画布拖拽金标（RGL 折回 vs sortable 索引移动）', () => {
  it('往返稳定性：流式派生再按 (y,x) 折回，顺序不变', () => {
    const sets: W[][] = [
      [],
      [w('a')],
      [w('a', 12), w('b', 6), w('c', 6), w('d', 4), w('e', 4), w('f', 4)],
      [w('a', 3, 2), w('b', 3), w('c', 6, 3), w('d', 2), w('e', 5, 2), w('f', 7), w('g', 1)],
      [w('a', 8), w('b', 8), w('c', 8), w('d', 2, 4), w('e', 10)],
    ]
    for (const set of sets) {
      expect(rglFoldBack(set)).toEqual(set.map((x) => x.id))
      // 窄屏列数下同样稳定（尺寸钳制不改顺序）
      expect(rglFoldBack(set, 4)).toEqual(set.map((x) => x.id))
      expect(rglFoldBack(set, 2)).toEqual(set.map((x) => x.id))
    }
  })

  it('单步落位：sortable 索引移动 = 旧路径放到同槽位后折回', () => {
    const base = [w('a', 4), w('b', 4, 2), w('c', 4), w('d', 6), w('e', 6), w('f', 3), w('g', 9)]
    for (let from = 0; from < base.length; from++) {
      for (let to = 0; to < base.length; to++) {
        const sortableOrder = applyIndexMove(base, from, to).map((x) => x.id)
        const rglOrder = rglFoldBack(applyIndexMove(base, from, to))
        expect(rglOrder).toEqual(sortableOrder)
      }
    }
  })

  it('多步操作序列：同序列两条路径落盘顺序一致', () => {
    const base = [w('a', 6), w('b', 3), w('c', 3, 2), w('d', 12), w('e', 4), w('f', 8)]
    const sequence: Array<[number, number]> = [
      [0, 4],
      [5, 1],
      [2, 2],
      [3, 0],
      [1, 5],
    ]
    const sortable = sequence.reduce((acc, [f, t]) => applyIndexMove(acc, f, t), base)
    // 旧路径每步都经 (y,x) 折回再继续（RGL 松手即写盘）
    const rgl = sequence.reduce((acc, [f, t]) => {
      const moved = applyIndexMove(acc, f, t)
      const folded = rglFoldBack(moved)
      const byId = new Map(moved.map((x) => [x.id, x]))
      return folded.map((id) => byId.get(id) as W)
    }, base)
    expect(rgl.map((x) => x.id)).toEqual(sortable.map((x) => x.id))
    // 尺寸不被顺序移动改动
    expect(sortable.map((x) => [x.colSpan, x.rowSpan])).toEqual(
      rgl.map((x) => [x.colSpan, x.rowSpan]),
    )
  })
})
