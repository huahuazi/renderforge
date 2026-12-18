/**
 * 自动取景（Auto Framing）
 *
 * 目标：不再依赖写死的 6 个机位，而是在球面上撒 32 个候选方向，
 * 每个方向离屏渲染一张 256×256 的 PartMask，用「像素覆盖率」+
 * 「轮廓复杂度」打分，挑出 8 个互不重复的好机位。
 *
 * 本模块只包含纯函数与打分编排逻辑，真正的离屏渲染由 Viewer
 * 通过 DirectionScorer 接口提供，因此这里的数学可以独立推理/测试。
 */

import type { CameraCandidate } from '../types'

/** 单个方向的打分原料。 */
export interface DirectionScore {
  /** 目标像素占画面比例 0..1 */
  coverage: number
  /** 轮廓分 0..1（见 contourScore） */
  contour: number
}

/** Viewer 需要实现的最小接口。 */
export interface DirectionScorer {
  scoreDirection(
    dir: [number, number, number],
    size: number,
  ): DirectionScore
}

export interface ComposeOptions {
  /** 候选方向数量，默认 32 */
  count?: number
  /** 离屏 mask 边长，默认 256 */
  size?: number
  /** 每批处理多少个方向后让出主线程，默认 4 */
  batch?: number
  /** 最终保留机位数，默认 8 */
  topN?: number
  /** 方向去重的最小夹角（度），默认 25 */
  minAngleDeg?: number
  /** 中止信号：切模型时丢弃上一次取景 */
  signal?: AbortSignal
  /** 进度回调（已完成数 / 总数） */
  onProgress?: (done: number, total: number) => void
}

/** View-space distances (not ray lengths). Keep the near plane in front of the
 * nearest possible surface, even when the eye enters the model's bounding sphere. */
export function cameraClipRange(centerDepth: number, radius: number) {
  const r = Math.max(radius, 1e-8)
  const epsilon = r * 1e-4
  const near = Math.max(epsilon, centerDepth - r * 1.05)
  // Leave space for the shadow plane beyond the model.
  return { near, far: Math.max(near + epsilon, centerDepth + r * 6) }
}

/** 综合分权重 */
export const COVERAGE_WEIGHT = 0.65
export const CONTOUR_WEIGHT = 0.35

/** 必须强留的三个工程机位。 */
export const ANCHOR_PRESETS: ReadonlyArray<{
  id: string
  label: string
  dir: [number, number, number]
}> = [
  { id: 'hero', label: '45° 主视', dir: [1, 0.62, 1] },
  { id: 'front', label: '前视', dir: [0, 0, 1] },
  { id: 'top', label: '顶视', dir: [0, 1, 0.001] },
]

const ANCHOR_IDS = new Set(ANCHOR_PRESETS.map((a) => a.id))

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  if (v < 0) return 0
  if (v > 1) return 1
  return v
}

/**
 * Fibonacci 球面均匀采样，返回 count 个单位方向。
 * 极点首尾各一个，中间螺旋分布，避免赤道堆积。
 */
export function fibonacciDirections(count: number): [number, number, number][] {
  const n = Math.max(1, Math.floor(count))
  const out: [number, number, number][] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    // i=0 → y=1（顶），i=n-1 → y=-1（底）
    const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = golden * i
    out.push([Math.cos(theta) * r, y, Math.sin(theta) * r])
  }
  return out
}

/**
 * 覆盖率评分：太小的主体（看不清细节）与撑满画面的主体（边缘被裁）
 * 都不要；[0.18, 0.42] 视为黄金区间给满分，两端线性过渡。
 */
export function coverageScore(coverage: number): number {
  if (!Number.isFinite(coverage) || coverage <= 0) return 0
  if (coverage < 0.1) return 0
  if (coverage > 0.6) return 0
  if (coverage >= 0.18 && coverage <= 0.42) return 1
  if (coverage < 0.18) return clamp01((coverage - 0.1) / 0.08)
  return clamp01((0.6 - coverage) / 0.18)
}

/**
 * 轮廓评分：把 mask 二值化后统计边界像素 P 与面积 A。
 *
 * 理想的圆满足 P = 2√(πA)，代入得 0.5 分；形状越不规则（凹槽、台阶、
 * 叶片），边界相对周长越大，分数越高，最高 1.0。碎屑与小目标因为
 * 覆盖率分已经很低，不会靠这一项翻盘。
 */
export function contourScore(perimeter: number, area: number): number {
  if (!Number.isFinite(perimeter) || !Number.isFinite(area)) return 0
  if (area <= 0 || perimeter <= 0) return 0
  const ratio = perimeter / (2 * Math.sqrt(Math.PI * area))
  return clamp01(ratio / 2)
}

export function combinedScore(s: DirectionScore): number {
  return COVERAGE_WEIGHT * coverageScore(s.coverage) + CONTOUR_WEIGHT * clamp01(s.contour)
}

function dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function lengthOf(v: [number, number, number]): number {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
}

/**
 * 两个方向的夹角（度）。
 * 注意：调用方传进来的方向不一定归一化（工程机位写的是 [1, 0.62, 1] 这种
 * 可读比例），所以这里必须先各自归一化再点乘，否则会算出 0° 这种鬼结果，
 * 把去重逻辑带偏。
 */
export function angleBetweenDeg(
  a: [number, number, number],
  b: [number, number, number],
): number {
  const la = lengthOf(a)
  const lb = lengthOf(b)
  if (la < 1e-9 || lb < 1e-9) return 0
  const cos = dot(a, b) / (la * lb)
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve())
    } else {
      setTimeout(resolve, 0)
    }
  })
}

interface Scored {
  id: string
  label: string
  dir: [number, number, number]
  score: number
  coverage: number
}

/**
 * 主流程：打分 → 排序 → 按夹角去重 → top N → 强留三个工程机位。
 *
 * 每处理 batch 个方向让出一次主线程，保证 UI 不卡死；
 * 32 + 3 个 256² 离屏渲染目标 3 秒内完成。
 */
export async function composeCandidates(
  scorer: DirectionScorer,
  opts: ComposeOptions = {},
): Promise<CameraCandidate[]> {
  const count = opts.count ?? 32
  const size = opts.size ?? 256
  const batch = Math.max(1, opts.batch ?? 4)
  const topN = Math.max(1, opts.topN ?? 8)
  const minAngleDeg = opts.minAngleDeg ?? 25
  const signal = opts.signal

  const directions = fibonacciDirections(count)
  const total = directions.length + ANCHOR_PRESETS.length
  const scored: Scored[] = []

  let done = 0
  for (let i = 0; i < directions.length; i += batch) {
    if (signal?.aborted) return []
    const end = Math.min(i + batch, directions.length)
    for (let k = i; k < end; k++) {
      const dir = directions[k]
      const s = scorer.scoreDirection(dir, size)
      scored.push({
        id: `auto-${k}`,
        label: `视角 ${k + 1}`,
        dir,
        score: combinedScore(s),
        coverage: s.coverage,
      })
    }
    done = end
    opts.onProgress?.(done, total)
    if (end < directions.length) await nextFrame()
    if (signal?.aborted) return []
  }

  // 三个工程机位也要有自己的分数（用户点过去时排序仍一致）
  for (const anchor of ANCHOR_PRESETS) {
    if (signal?.aborted) return []
    const s = scorer.scoreDirection(anchor.dir, size)
    scored.push({
      id: anchor.id,
      label: anchor.label,
      dir: anchor.dir,
      score: combinedScore(s),
      coverage: s.coverage,
    })
  }
  opts.onProgress?.(total, total)

  const sorted = [...scored].sort((a, b) => b.score - a.score)
  const picked: Scored[] = []

  // 第一步：三个工程机位先入座，作为去重基准。
  // 之所以不「先挑前 8 再补工程机位」：Fibonacci 采样在极点处会落在 [0,1,0]，
  // 与顶视 [0,1,0.001] 几乎重合，后补的机位会顶掉末位、留下一个和顶视
  // 视觉上完全一样的「视角 N」，白白浪费一个槽位。先入座即可保证
  // 8 个机位两两夹角都 ≥ minAngleDeg。
  for (const anchor of ANCHOR_PRESETS) {
    if (picked.length >= topN) break
    const entry = scored.find((s) => s.id === anchor.id)
    if (entry) picked.push(entry)
  }

  // 第二步：按分数从高到低填充剩余槽位，与已选方向太近的直接跳过
  for (const cand of sorted) {
    if (picked.length >= topN) break
    if (ANCHOR_IDS.has(cand.id)) continue
    const tooClose = picked.some((p) => angleBetweenDeg(p.dir, cand.dir) < minAngleDeg)
    if (tooClose) continue
    picked.push(cand)
  }

  // 机位条按综合分从高到低排（工程机位也参与排序，只是不会被挤出去），
  // 第一个就是「自动取景」的落地机位。
  const ordered = [...picked].sort((a, b) => b.score - a.score)

  return ordered.map((p) => ({
    id: p.id,
    label: p.label,
    dir: [p.dir[0], p.dir[1], p.dir[2]] as [number, number, number],
    score: p.score,
    coverage: p.coverage,
  }))
}
