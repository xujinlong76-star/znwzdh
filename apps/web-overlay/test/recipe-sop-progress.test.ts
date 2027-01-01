/**
 * 守卫：架构配方 SOP 完成态存档形状校验（#844，fixall 2027-01-02 07:17）。
 * 脏存档不崩卡片、不假完成；合法存档不回退。
 */
import { describe, expect, it } from 'vitest'
import {
  countCompletedSopSteps,
  parseCompletedSopSteps,
} from '../src/lib/recipe-sop-progress'

describe('parseCompletedSopSteps', () => {
  it('合法存档原样保留顺序', () => {
    expect(parseCompletedSopSteps('[3,1,2]')).toEqual([3, 1, 2])
    expect(parseCompletedSopSteps('[]')).toEqual([])
  })

  it('非数组存档降级为空，不抛错', () => {
    for (const raw of ['123', '"abc"', '{"a":1}', 'true', 'null', '{broken', '', null, undefined]) {
      expect(parseCompletedSopSteps(raw as string | null | undefined)).toEqual([])
    }
  })

  it('脏元素跳过：字符串步号不强转、重复去重、负数/小数/超大丢弃', () => {
    expect(parseCompletedSopSteps('["1",2,2,-3,1.5,0,100001,null,{},[4],5]')).toEqual([2, 5])
  })
})

describe('countCompletedSopSteps', () => {
  it('只计与清单交集，越界/漂移步号不虚高', () => {
    expect(countCompletedSopSteps([7, 8, 9], [1, 2, 3])).toBe(0)
    expect(countCompletedSopSteps([1, 3, 99], [1, 2, 3])).toBe(2)
    expect(countCompletedSopSteps([1, 2, 3], [1, 2, 3])).toBe(3)
    expect(countCompletedSopSteps([], [1])).toBe(0)
    expect(countCompletedSopSteps([1], [])).toBe(0)
  })
})
