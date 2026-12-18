/**
 * 取片区间（triRange.ts）
 *
 * 这个模块是「把一位数字的错误锁进断言」的产物。
 *
 * 事故经过：`position` 是「每三角形 9 个 float」的布局，但 `highlightFace`
 * 曾按「每三角形 3 个」算起点与长度 —— 于是 88.8% 的高亮区域跑到面外、起点
 * 落在三角形中间，用户看到的是散落的碎三角。根因不是数学难，而是这段算术
 * 藏在需要 WebGL 才能构造的 `Viewer` 里，node 下写不出断言，只能靠人眼。
 *
 * 契约（v2，由实现方定）：参数不自洽时**抛错**，不再返回 null。
 * 意思是「宁可让异常冒出来，也不要静默少画一个面」——比原来的静默跳过更容易
 * 暴露上游几何数据的问题。所以下面所有非法输入断言的都是 toThrow。
 *
 * 这里每一条断言都在守同一个东西：**count 必须等于 triCount × 9**。
 * 有人把常量改回 3、或者把公式写成 ×3，第一时间就会红。
 */
import { describe, it, expect } from 'vitest'
import { faceFloatRange, FLOATS_PER_TRIANGLE, type FaceFloatRange } from '../triRange'

describe('T1. 布局常量与单位一致性', () => {
  it('每个三角形占 9 个 float（3 顶点 × xyz）', () => {
    expect(FLOATS_PER_TRIANGLE).toBe(9)
  })

  it('9 能被 3 整除（float 数与顶点数的换算必须整除）', () => {
    expect(FLOATS_PER_TRIANGLE % 3).toBe(0)
  })
})

describe('T2. 正常区间：这就是当年算错的那道算术', () => {
  const r: FaceFloatRange = faceFloatRange({ triStart: 34, triCount: 33 }, 0, 100000)

  it('面 {triStart:34, triCount:33} 在部件起点 0 → start 306 / count 297', () => {
    expect(r.start).toBe(306)
    expect(r.count).toBe(297)
  })

  it('start 是 9 的倍数（3 倍公式算不出这个值）', () => {
    expect(r.start % FLOATS_PER_TRIANGLE).toBe(0)
  })

  it('防回归到 3：start 必须等于 localTri × 9，绝不能等于 localTri × 3', () => {
    const localTri = 34
    const out = faceFloatRange({ triStart: localTri, triCount: 33 }, 0, 100000)
    expect(out.start).toBe(localTri * 9)
    expect(out.start).not.toBe(localTri * 3)
  })

  it('count 严格等于 triCount × 9（这条直接锁住 9 vs 3）', () => {
    const out = faceFloatRange({ triStart: 10, triCount: 7 }, 0, 100000)
    expect(out.count).toBe(7 * 9)
    expect(out.count).not.toBe(7 * 3)
  })

  it('count 一定是 9 的整数倍（下游按 3 个 float 一顶点才切得开）', () => {
    for (const triCount of [1, 2, 3, 7, 33, 1000]) {
      const out = faceFloatRange({ triStart: 0, triCount }, 0, 10_000_000)
      expect(out.count % FLOATS_PER_TRIANGLE).toBe(0)
      expect(out.count / 3).toBe(triCount * 3)
    }
  })

  it('部件有全局起点时按本地偏移算（36-20=16 → start 144）', () => {
    const out = faceFloatRange({ triStart: 36, triCount: 4 }, 20, 100000)
    expect(out.start).toBe(16 * 9)
    expect(out.count).toBe(4 * 9)
  })

  it('面正好覆盖整个部件：start 0，count = 总数 × 9', () => {
    const totalTri = 128
    const out = faceFloatRange({ triStart: 0, triCount: totalTri }, 0, totalTri * 9)
    expect(out.start).toBe(0)
    expect(out.count).toBe(totalTri * 9)
  })

  it('随机面的一致性：count 恒等于 triCount × 9，start 恒为 9 的倍数', () => {
    let seed = 7
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    for (let i = 0; i < 200; i++) {
      const partTriStart = Math.floor(rnd() * 1000)
      const localTri = Math.floor(rnd() * 1000)
      const triCount = 1 + Math.floor(rnd() * 500)
      const out = faceFloatRange(
        { triStart: partTriStart + localTri, triCount },
        partTriStart,
        10_000_000,
      )
      expect(out.start).toBe(localTri * 9)
      expect(out.count).toBe(triCount * 9)
    }
  })
})

describe('T3. 参数不自洽必须抛错，且错误信息带得上排查用的值', () => {
  it('区间刚好顶到 position 末尾 → 允许（闭区间边界）', () => {
    const out = faceFloatRange({ triStart: 0, triCount: 4 }, 0, 36)
    expect(out.start + out.count).toBe(36)
  })

  it('区间超出 position 长度 1 个 float → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: 4 }, 0, 35)).toThrow(/越界/)
  })

  it('position 长度不足一个三角形 → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: 1 }, 0, 8)).toThrow()
  })

  it('面的起点在部件起点之前 → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 5, triCount: 2 }, 10, 100000)).toThrow(/早于部件起点/)
  })

  it('起点正好等于数组长度（已经没数据可读）→ 抛错', () => {
    expect(() => faceFloatRange({ triStart: 4, triCount: 1 }, 0, 36)).toThrow(/超出数组长度/)
  })

  it('triCount = 0 → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: 0 }, 0, 1000)).toThrow(/triCount 必须为正/)
  })

  it('triCount 为负数 → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: -3 }, 0, 1000)).toThrow(/triCount 必须为正/)
  })

  it('triCount 为 NaN → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: Number.NaN }, 0, 1000)).toThrow(/面参数非法/)
  })

  it('triCount 为 Infinity → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: Number.POSITIVE_INFINITY }, 0, 1000)).toThrow(/面参数非法/)
  })

  it('triStart 为 NaN → 抛错', () => {
    expect(() => faceFloatRange({ triStart: Number.NaN, triCount: 1 }, 0, 1000)).toThrow(/面参数非法/)
  })

  it('partTriStart 非有限值 → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: 1 }, Number.NaN, 1000)).toThrow(/partTriStart/)
  })

  it('positionLength 非有限值 → 抛错', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: 1 }, 0, Number.POSITIVE_INFINITY)).toThrow(/positionLength/)
  })

  it('错误信息里带具体数值（不查代码也能定位是哪个面坏了）', () => {
    expect(() => faceFloatRange({ triStart: 0, triCount: 4 }, 0, 35)).toThrow(/start=0, count=36, 长度=35/)
  })
})

describe('T4. 组合行为：多面拼接正好铺满，不重叠不留空', () => {
  it('三个连续面依次取区间，首尾相接且覆盖全部三角形', () => {
    const partTriStart = 40
    const faces = [
      { triStart: 40, triCount: 10 },
      { triStart: 50, triCount: 5 },
      { triStart: 55, triCount: 20 },
    ]
    const totalTri = 35
    const positionLength = totalTri * 9
    const ranges = faces.map((f) => faceFloatRange(f, partTriStart, positionLength))

    expect(ranges[0].start).toBe(0)
    expect(ranges[0].start + ranges[0].count).toBe(ranges[1].start)
    expect(ranges[1].start + ranges[1].count).toBe(ranges[2].start)
    expect(ranges[2].start + ranges[2].count).toBe(positionLength)
    expect(ranges.reduce((s, x) => s + x.count, 0)).toBe(positionLength)
  })

  it('子数组范围落在 position 长度内，不会静默返回短数组（subarray 会被截断）', () => {
    const positionLength = 90
    const out = faceFloatRange({ triStart: 2, triCount: 3 }, 0, positionLength)
    const slice = new Float32Array(positionLength).subarray(out.start, out.start + out.count)
    expect(slice.length).toBe(out.count)
  })
})
