/**
 * 自动取景（framing.ts）· 第一道网
 *
 * 这里全是纯函数，零 mock、零 I/O —— 任何一条红了都说明数学逻辑坏了，
 * 不需要怀疑测试环境。离屏渲染由 Viewer 通过 DirectionScorer 注入，
 * 所以打分编排也能在这里用假 scorer 完整覆盖。
 */
import { describe, it, expect } from 'vitest'
import {
  angleBetweenDeg,
  cameraClipRange,
  ANCHOR_PRESETS,
  COVERAGE_WEIGHT,
  CONTOUR_WEIGHT,
  combinedScore,
  composeCandidates,
  contourScore,
  coverageScore,
  fibonacciDirections,
  type DirectionScorer,
} from '../framing'

const toDeg = (rad: number) => (rad * 180) / Math.PI

/** 假 scorer：三种典型分布，用来压去重逻辑 */
function makeScorer(kind: 'uniform' | 'random' | 'greedyArea', seed = 1): DirectionScorer {
  let state = seed
  const rnd = () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
  return {
    scoreDirection(dir) {
      if (kind === 'random') return { coverage: 0.05 + rnd() * 0.8, contour: rnd() }
      if (kind === 'greedyArea') {
        const coverage = 0.18 + 0.24 * Math.abs(dir[0]) + 0.05 * rnd()
        return { coverage, contour: 0.5 + 0.4 * rnd() }
      }
      return { coverage: 0.3, contour: 0.5 }
    },
  }
}

describe('A1. angleBetweenDeg 必须先归一化', () => {
  it('正交向量 [1,0,0] × [0,1,0] = 90°', () => {
    expect(angleBetweenDeg([1, 0, 0], [0, 1, 0])).toBeCloseTo(90, 9)
  })

  it('未归一化的工程机位 [1,0.62,1] × [0,0,1] 等于真实夹角 49.639°，而不是 0°', () => {
    const expected = toDeg(Math.acos(1 / Math.sqrt(1 + 0.62 * 0.62 + 1)))
    const actual = angleBetweenDeg([1, 0.62, 1], [0, 0, 1])
    expect(actual).toBeCloseTo(expected, 9)
    expect(actual).toBeGreaterThan(1)
  })

  it('同向不同模长 [3,0,0] × [1,0,0] = 0°（裸点乘会算出 NaN）', () => {
    expect(angleBetweenDeg([3, 0, 0], [1, 0, 0])).toBeCloseTo(0, 9)
  })

  it('反向向量 [0,0,2] × [0,0,-3] = 180°', () => {
    expect(angleBetweenDeg([0, 0, 2], [0, 0, -3])).toBeCloseTo(180, 9)
  })

  it('自身夹角 = 0°', () => {
    expect(angleBetweenDeg([1, 0.62, 1], [1, 0.62, 1])).toBeCloseTo(0, 9)
  })

  it('三个工程机位两两夹角都远大于去重阈值 25°', () => {
    const [hero, front, top] = ANCHOR_PRESETS
    expect(angleBetweenDeg(hero.dir, front.dir)).toBeGreaterThan(25)
    expect(angleBetweenDeg(hero.dir, top.dir)).toBeGreaterThan(25)
    expect(angleBetweenDeg(front.dir, top.dir)).toBeGreaterThan(25)
  })
})

describe('A2. coverageScore 分段点与连续性', () => {
  const table: Array<[number, number, string]> = [
    [0, 0, '零覆盖率'],
    [0.05, 0, '低于下限'],
    [0.1, 0, '分段点 0.10'],
    [0.14, 0.5, '过渡区中点'],
    [0.18, 1, '黄金区间下沿'],
    [0.3, 1, '黄金区间内部'],
    [0.42, 1, '黄金区间上沿'],
    [0.51, 0.5, '衰减区中点'],
    [0.6, 0, '分段点 0.60'],
    [0.7, 0, '高于上限'],
    [1, 0, '画面全满'],
  ]

  it.each(table)('coverageScore(%f) = %f（%s）', (coverage, expected) => {
    expect(coverageScore(coverage)).toBeCloseTo(expected, 9)
  })

  it.each([0.1, 0.18, 0.42, 0.6])('分段点 %f 处连续，没有台阶', (point) => {
    const eps = 1e-6
    const left = coverageScore(point - eps)
    const mid = coverageScore(point)
    const right = coverageScore(point + eps)
    expect(Math.abs(left - right)).toBeLessThan(1e-3)
    expect(Math.abs(left - mid)).toBeLessThan(1e-3)
  })

  it('NaN 与负数一律给 0 分，不污染排序', () => {
    expect(coverageScore(Number.NaN)).toBe(0)
    expect(coverageScore(-1)).toBe(0)
  })

  it('上升段与下降段都单调', () => {
    let rising = true
    for (let c = 0.1; c < 0.18; c += 0.005) {
      if (coverageScore(c + 0.005) < coverageScore(c) - 1e-12) rising = false
    }
    let falling = true
    for (let c = 0.42; c < 0.6; c += 0.005) {
      if (coverageScore(c + 0.005) > coverageScore(c) + 1e-12) falling = false
    }
    expect(rising).toBe(true)
    expect(falling).toBe(true)
  })
})

describe('A2b. 轮廓分与综合权重', () => {
  it('两项权重之和为 1', () => {
    expect(COVERAGE_WEIGHT + CONTOUR_WEIGHT).toBeCloseTo(1, 12)
  })

  it('理想圆（P = 2√(πA)）得 0.5 分', () => {
    const area = 1000
    const perimeter = 2 * Math.sqrt(Math.PI * area)
    expect(contourScore(perimeter, area)).toBeCloseTo(0.5, 9)
  })

  it('空面积 / 非法输入给 0 分', () => {
    expect(contourScore(100, 0)).toBe(0)
    expect(contourScore(Number.NaN, 10)).toBe(0)
  })

  it('覆盖率与轮廓双满分时综合分为 1', () => {
    expect(combinedScore({ coverage: 0.3, contour: 1 })).toBeCloseTo(1, 12)
  })
})

describe('A5. Fibonacci 采样均匀性与重复检查', () => {
  const dirs = fibonacciDirections(32)

  it('产出 32 个方向', () => {
    expect(dirs).toHaveLength(32)
  })

  it('全部是单位向量', () => {
    for (const d of dirs) expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 9)
  })

  it('32 个 y 纬度互不相同，因此不可能有重复点', () => {
    const unique = new Set(dirs.map((d) => d[1].toFixed(12)))
    expect(unique.size).toBe(32)
  })

  it('两两夹角全部大于 0（无重复方向）', () => {
    let min = Number.POSITIVE_INFINITY
    for (let i = 0; i < dirs.length; i++) {
      for (let j = i + 1; j < dirs.length; j++) {
        min = Math.min(min, angleBetweenDeg(dirs[i], dirs[j]))
      }
    }
    expect(min).toBeGreaterThan(0.01)
  })

  it('最小夹角小于 25°，说明去重逻辑确实在起作用（不是白跑）', () => {
    let min = Number.POSITIVE_INFINITY
    for (let i = 0; i < dirs.length; i++) {
      for (let j = i + 1; j < dirs.length; j++) {
        min = Math.min(min, angleBetweenDeg(dirs[i], dirs[j]))
      }
    }
    expect(min).toBeLessThan(25)
  })

  it('最近邻夹角变异系数 < 0.30（均匀性）', () => {
    const nearest = dirs.map((d, i) =>
      Math.min(...dirs.filter((_, j) => j !== i).map((other) => angleBetweenDeg(d, other))),
    )
    const mean = nearest.reduce((sum, v) => sum + v, 0) / nearest.length
    const variance = nearest.reduce((sum, v) => sum + (v - mean) ** 2, 0) / nearest.length
    expect(Math.sqrt(variance) / mean).toBeLessThan(0.3)
  })

  it('极点落在 [0,1,0] 与 [0,-1,0]，顶视锚点 [0,1,0.001] 与 i=0 几乎重合（去重会排掉它）', () => {
    expect(dirs[0][1]).toBeCloseTo(1, 9)
    expect(dirs[31][1]).toBeCloseTo(-1, 9)
    expect(angleBetweenDeg(dirs[0], [0, 1, 0.001])).toBeLessThan(1)
    expect(angleBetweenDeg(dirs[31], [0, 1, 0.001])).toBeGreaterThan(170)
  })
})

describe('A3 / A4. composeCandidates 去重与工程机位保留', () => {
  const combos = (['uniform', 'random', 'greedyArea'] as const).flatMap((kind) =>
    [1, 7, 42, 1234].map((seed) => [kind, seed] as const),
  )

  describe.each(combos)('%s / seed=%i', (kind, seed) => {
    it('返回 8 个机位', async () => {
      const result = await composeCandidates(makeScorer(kind, seed))
      expect(result).toHaveLength(8)
    })

    it('8 个机位两两夹角 ≥ 25°', async () => {
      const result = await composeCandidates(makeScorer(kind, seed))
      for (let i = 0; i < result.length; i++) {
        for (let j = i + 1; j < result.length; j++) {
          expect(angleBetweenDeg(result[i].dir, result[j].dir)).toBeGreaterThanOrEqual(25 - 1e-9)
        }
      }
    })

    it('三个工程机位一个都不少', async () => {
      const result = await composeCandidates(makeScorer(kind, seed))
      const ids = result.map((r) => r.id)
      expect(ids).toContain('hero')
      expect(ids).toContain('front')
      expect(ids).toContain('top')
    })

    it('id 无重复', async () => {
      const result = await composeCandidates(makeScorer(kind, seed))
      expect(new Set(result.map((r) => r.id)).size).toBe(result.length)
    })

    it('按综合分降序排列', async () => {
      const result = await composeCandidates(makeScorer(kind, seed))
      for (let i = 1; i < result.length; i++) {
        expect(result[i - 1].score).toBeGreaterThanOrEqual(result[i].score)
      }
    })
  })
})

describe('A6. 进度回调与中断', () => {
  it('进度总数是 32 个候选 + 3 个工程机位 = 35', async () => {
    let last: [number, number] | null = null
    await composeCandidates(makeScorer('uniform'), {
      onProgress: (done, total) => {
        last = [done, total]
      },
    })
    expect(last).toEqual([35, 35])
  })

  it('已 abort 时直接返回空数组（切模型丢弃上一次取景）', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await composeCandidates(makeScorer('uniform'), { signal: controller.signal })
    expect(result).toEqual([])
  })

  it('topN = 3 时仍然只保留三个工程机位', async () => {
    const result = await composeCandidates(makeScorer('uniform'), { topN: 3 })
    expect(result).toHaveLength(3)
    expect(result.map((r) => r.id).sort()).toEqual(['front', 'hero', 'top'])
  })

  it('候选池只有 8 个时仍能凑满 8 个机位', async () => {
    const result = await composeCandidates(makeScorer('uniform'), { count: 8, topN: 8 })
    expect(result).toHaveLength(8)
  })

  it('返回的 dir 是拷贝，改结果不会污染内部候选', async () => {
    const result = await composeCandidates(makeScorer('uniform'))
    const before = [...result[0].dir]
    result[0].dir[0] = 999
    const again = await composeCandidates(makeScorer('uniform'))
    expect(again[0].dir).toEqual(before)
  })
})


describe('缩放后渲染与拾取的裁剪范围', () => {
  it.each([0.001, 10, 2e5])('模型半径 %i：放大、缩小后都包含可见表面', r => {
    for (const d of [0.8*r, 1.01*r, 1.7*r, 5*r, 300*r]) {
      const { near, far } = cameraClipRange(d, r)
      expect(near).toBeGreaterThan(0)
      expect(near).toBeLessThan(d - 0.6*r)  // 同一个位于球内的正面
      if (d > r) expect(near).toBeLessThan(d - r)
      expect(far).toBeGreaterThan(d + r)
    }
  })
  it('平移到模型后方时投影仍然有效', () => {
    const { near, far } = cameraClipRange(-100, 1)
    expect(far).toBeGreaterThan(near)
    expect(near).toBeGreaterThan(0)
  })
})
