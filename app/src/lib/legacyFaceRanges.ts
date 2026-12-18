/**
 * occt-import-js 的 brep_faces 里 first/last 的语义在版本间有漂移：
 * 有的是「三角形序号」，有的是「index 数组元素偏移」（triIndex × 3）。
 *
 * 判据从「maxLast 与 triangleTotal 比倍率」换成「两种解释各算一遍覆盖率取最优」：
 * 倍率猜测要求两者差着一整个 3 倍关系才判得准，一旦库版本产生「含尾偏移」
 * （last = 3i + 2）这种中间形态就会判错，而判错的表现是面范围整体缩水/膨胀，
 * 用户看到的是"点面点不准"这种很难归因的现象。
 *
 * 覆盖率判据直接问「哪种解释能把三角形总数解释得更完整」：
 * - 三角形序号解释（含尾）：covered = Σ(last - first + 1)
 * - 偏移解释（含尾）：      covered = Σ(⌊last/3⌋ - ⌊first/3⌋ + 1)
 * 只要有一条越界，就说明这个解释根本不成立，直接重罚。
 */
export function detectFaceIndexMode(
  brepFaces: Array<{ first: number; last: number }>,
  triangleTotal: number,
): 'triangle' | 'offset' {
  if (brepFaces.length === 0 || triangleTotal <= 0) return 'triangle'

  const coverageOf = (mode: 'triangle' | 'offset'): number => {
    let covered = 0
    let outOfBounds = 0
    for (const f of brepFaces) {
      const s = mode === 'offset' ? Math.floor(f.first / 3) : f.first
      const e = mode === 'offset' ? Math.floor(f.last / 3) : f.last
      if (!Number.isFinite(s) || !Number.isFinite(e) || e < s || s < 0 || e >= triangleTotal) {
        outOfBounds++
        continue
      }
      covered += e - s + 1
    }
    // 一条越界就足以否定该解释；用整体量级做惩罚，保证它一定排在另一个后面
    return outOfBounds > 0 ? covered - triangleTotal * outOfBounds : covered
  }

  const asTriangle = coverageOf('triangle')
  const asOffset = coverageOf('offset')
  return asOffset > asTriangle ? 'offset' : 'triangle'
}

export interface LocalFaceRange {
  /** 本地面在部件内覆盖的三角形起点（含） */
  start: number
  /** 覆盖的三角形数量 */
  count: number
}

/**
 * 把 brep_faces 换算成部件内的三角形区间（含尾）。
 *
 * 这条「含尾」规则曾经写错过：早期把 `last` 当「不含」，每个面少算 1 个三角形，
 * 160 个面就有 160 个三角形不属于任何面 —— `pick()` 命中它们时返回 null，
 * 用户表现为"点在模型上没反应"。所以单独抽成纯函数并交给断言看守。
 */
export function buildLocalFaceRanges(
  brepFaces: Array<{ first: number; last: number }>,
  triangleTotal: number,
  mode: 'triangle' | 'offset',
): LocalFaceRange[] {
  if (triangleTotal <= 0) return []
  const toTriIndex = mode === 'offset'
    ? (v: number) => Math.floor(v / 3)
    : (v: number) => v

  return brepFaces.map((bf) => {
    const s = Math.max(0, Math.min(toTriIndex(bf.first), triangleTotal - 1))
    const e = Math.min(toTriIndex(bf.last) + 1, triangleTotal)
    return { start: s, count: Math.max(1, e - s) }
  })
}

