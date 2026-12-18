/**
 * B-rep 面索引解释与区间换算（parseCad.ts 的两个纯函数）
 *
 * 这两个函数守的是两个真实事故：
 *
 * 1. **`last` 是含尾的**。早期把它当「不含」处理，每个面少算 1 个三角形：
 *    as1 模型 160 个面就有 160 个三角形（3.2%）不属于任何面，`pick()` 命中
 *    它们返回 null，用户表现是「点在模型上没反应」。
 * 2. **`brep_faces` 的索引有两种解释**（三角形序号 / float 偏移）。选错解释
 *    整个模型的拾取会错位，所以在两种解释里各算一次覆盖率取最优。
 *
 * 这里不碰 WASM，输入是普通对象数组，可以放心断言到每个数字。
 */
import { describe, it, expect } from 'vitest'
import { buildLocalFaceRanges, detectFaceIndexMode } from '../legacyFaceRanges'

/** 真实 mesh「nut」的 8 个 B-rep 面，共 152 个三角形 */
const NUT_FACES = [
  { first: 0, last: 39 },
  { first: 40, last: 41 },
  { first: 42, last: 43 },
  { first: 44, last: 45 },
  { first: 46, last: 47 },
  { first: 48, last: 81 },
  { first: 82, last: 115 },
  { first: 116, last: 151 },
]
const NUT_TRIANGLES = 152

/** 把三角形索引形态转成 float 偏移形态（×3，last 取第 3 个 float 的下标） */
const toOffsetForm = (faces: Array<{ first: number; last: number }>) =>
  faces.map((f) => ({ first: f.first * 3, last: f.last * 3 + 2 }))

/** 统计有多少三角形不被任何面覆盖 */
function orphanTriangles(ranges: Array<{ start: number; count: number }>, total: number): number {
  const owner = new Int32Array(total).fill(-1)
  ranges.forEach((r, faceIndex) => {
    for (let t = r.start; t < r.start + r.count && t < total; t++) owner[t] = faceIndex
  })
  let orphan = 0
  for (let t = 0; t < total; t++) if (owner[t] === -1) orphan++
  return orphan
}

describe('P1. detectFaceIndexMode：在两种解释里取覆盖率更高的那个', () => {
  it('三角形形态 → triangle', () => {
    expect(detectFaceIndexMode(NUT_FACES, NUT_TRIANGLES)).toBe('triangle')
  })

  it('同一份数据 ×3（偏移形态）→ offset', () => {
    expect(detectFaceIndexMode(toOffsetForm(NUT_FACES), NUT_TRIANGLES)).toBe('offset')
  })

  it('单面覆盖全部（三角形形态）→ triangle', () => {
    expect(detectFaceIndexMode([{ first: 0, last: NUT_TRIANGLES - 1 }], NUT_TRIANGLES)).toBe('triangle')
  })

  it('单面覆盖全部（偏移形态，last=455）→ offset', () => {
    expect(detectFaceIndexMode([{ first: 0, last: NUT_TRIANGLES * 3 - 1 }], NUT_TRIANGLES)).toBe('offset')
  })

  it('空面列表 → 默认 triangle（没有证据时不乱猜）', () => {
    expect(detectFaceIndexMode([], NUT_TRIANGLES)).toBe('triangle')
  })

  it('triangleTotal 为 0 → 默认 triangle', () => {
    expect(detectFaceIndexMode(NUT_FACES, 0)).toBe('triangle')
  })

  it('两种解释打平时取 triangle（确定的默认值，不随数据抖动）', () => {
    expect(detectFaceIndexMode([{ first: 0, last: 0 }], 1)).toBe('triangle')
  })

  it('两种解释都非法（两处 NaN 打平）→ 走确定的默认 triangle，这是设计而非 bug', () => {
    // 记录这个行为：下一个人看到 "NaN 却返回 triangle" 不要当成缺陷去修
    expect(detectFaceIndexMode([{ first: Number.NaN, last: Number.NaN }], NUT_TRIANGLES)).toBe('triangle')
  })

  it('一条越界就足以否定该解释：三角形解释越界时判为 offset', () => {
    // {0,200} 在 152 个三角形下，三角形解释越界；偏移解释 floor(200/3)=66 在界内
    expect(detectFaceIndexMode([{ first: 0, last: 200 }], NUT_TRIANGLES)).toBe('offset')
  })

  it('NaN 值不崩：两种解释都会被判越界，回落到默认 triangle', () => {
    // NaN 在两种解释下都越界（triangle 直接用 NaN，offset 是 floor(NaN/3) 仍是 NaN），
    // 于是两边同样被惩罚、打平，走确定的默认值——比抛错更适合 WASM 数据不可信的场景
    expect(() => detectFaceIndexMode([{ first: Number.NaN, last: 10 }], NUT_TRIANGLES)).not.toThrow()
    expect(detectFaceIndexMode([{ first: Number.NaN, last: 10 }], NUT_TRIANGLES)).toBe('triangle')
  })
})

describe('P2. buildLocalFaceRanges：含尾规则与区间正确性（锁住那个 off-by-one）', () => {
  const ranges = buildLocalFaceRanges(NUT_FACES, NUT_TRIANGLES, 'triangle')

  it('nut 的 8 个面换算成预期区间', () => {
    expect(ranges).toEqual([
      { start: 0, count: 40 },
      { start: 40, count: 2 },
      { start: 42, count: 2 },
      { start: 44, count: 2 },
      { start: 46, count: 2 },
      { start: 48, count: 34 },
      { start: 82, count: 34 },
      { start: 116, count: 36 },
    ])
  })

  it('第一个面 {first:0,last:39} 覆盖 40 个三角形（含尾，不是 39）', () => {
    expect(ranges[0].count).toBe(40)
    expect(ranges[0].count).not.toBe(39)
  })

  it('区间总和正好等于三角形总数', () => {
    expect(ranges.reduce((s, r) => s + r.count, 0)).toBe(NUT_TRIANGLES)
  })

  it('相邻面首尾相接，中间不留空', () => {
    for (let i = 1; i < ranges.length; i++) {
      expect(ranges[i].start).toBe(ranges[i - 1].start + ranges[i - 1].count)
    }
  })

  it('最后一个面的末尾正好等于 triangleTotal', () => {
    const last = ranges[ranges.length - 1]
    expect(last.start + last.count).toBe(NUT_TRIANGLES)
  })

  it('孤儿三角形数量为 0（这条直接对应「点在模型上没反应」那个用户症状）', () => {
    expect(orphanTriangles(ranges, NUT_TRIANGLES)).toBe(0)
  })

  it('每个三角形恰好被一个面覆盖（不重叠）', () => {
    const owner = new Int32Array(NUT_TRIANGLES).fill(-1)
    let overlapped = 0
    for (const r of ranges) {
      for (let t = r.start; t < r.start + r.count && t < NUT_TRIANGLES; t++) {
        if (owner[t] !== -1) overlapped++
        owner[t] = 1
      }
    }
    expect(overlapped).toBe(0)
  })
})

describe('P3. 偏移形态与三角形形态结果完全一致（同时验 ÷3 与含尾）', () => {
  it('×3 的偏移数据换算结果与三角形形态逐项相同', () => {
    const fromTriangle = buildLocalFaceRanges(NUT_FACES, NUT_TRIANGLES, 'triangle')
    const fromOffset = buildLocalFaceRanges(toOffsetForm(NUT_FACES), NUT_TRIANGLES, 'offset')
    expect(fromOffset).toEqual(fromTriangle)
  })

  it('偏移形态下 also 无孤儿三角形', () => {
    const fromOffset = buildLocalFaceRanges(toOffsetForm(NUT_FACES), NUT_TRIANGLES, 'offset')
    expect(orphanTriangles(fromOffset, NUT_TRIANGLES)).toBe(0)
  })

  it('偏移模式对 first/last 都做 floor(÷3)', () => {
    // last=8 → floor(8/3)=2 → 区间 [0,3) 覆盖 3 个三角形
    expect(buildLocalFaceRanges([{ first: 0, last: 8 }], 10, 'offset')).toEqual([{ start: 0, count: 3 }])
  })
})

describe('P4. 防御性 clamp：来自 WASM 的数据不可信，但不能产出负区间', () => {
  it('triangleTotal 为 0 → 空数组', () => {
    expect(buildLocalFaceRanges(NUT_FACES, 0, 'triangle')).toEqual([])
  })

  it('面列表为空 → 空数组', () => {
    expect(buildLocalFaceRanges([], NUT_TRIANGLES, 'triangle')).toEqual([])
  })

  it('last 超出三角形总数 → 截断到总数，count 不为负', () => {
    const out = buildLocalFaceRanges([{ first: 0, last: 9999 }], NUT_TRIANGLES, 'triangle')
    expect(out[0].start).toBe(0)
    expect(out[0].count).toBe(NUT_TRIANGLES)
  })

  it('first 超出三角形总数 → 起点夹到最后一个三角形，至少覆盖 1 个', () => {
    const out = buildLocalFaceRanges([{ first: 9999, last: 10000 }], NUT_TRIANGLES, 'triangle')
    expect(out[0].start).toBe(NUT_TRIANGLES - 1)
    expect(out[0].count).toBeGreaterThanOrEqual(1)
    expect(out[0].start + out[0].count).toBeLessThanOrEqual(NUT_TRIANGLES)
  })

  it('first > last（逆序数据）不产生 0 或负数 count', () => {
    const out = buildLocalFaceRanges([{ first: 50, last: 10 }], NUT_TRIANGLES, 'triangle')
    expect(out[0].count).toBeGreaterThanOrEqual(1)
    expect(out[0].count).not.toBeLessThanOrEqual(0)
  })

  it('负数 first 被夹到 0', () => {
    const out = buildLocalFaceRanges([{ first: -10, last: 5 }], NUT_TRIANGLES, 'triangle')
    expect(out[0].start).toBe(0)
    expect(out[0].count).toBe(6)
  })

  it('单面覆盖全部 → 恰好一个面覆盖 0..total', () => {
    const out = buildLocalFaceRanges([{ first: 0, last: NUT_TRIANGLES - 1 }], NUT_TRIANGLES, 'triangle')
    expect(out).toEqual([{ start: 0, count: NUT_TRIANGLES }])
    expect(orphanTriangles(out, NUT_TRIANGLES)).toBe(0)
  })
})
