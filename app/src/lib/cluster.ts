/**
 * 几何连通面簇（Face Cluster）
 *
 * 背景：STEP 里「一个 B-rep 面」常常不等于用户眼里的「一个面」。
 * 典型例子是回转体筒身——CAD 导出时被切成 32 条竖向窄面，用户点上去只
 * 选中其中一条 1/32，视觉上就是"碎的小片"。这不是解析 bug，是 B-rep 的
 * 真实结构，所以需要在选择层做一次几何合并。
 *
 * 做法：以「共享边」为邻接关系做并查集，合并时看法线夹角——
 * 圆柱 32 段之间的夹角是 11.25°，能连成一片；筒身与底面是 90°，会断开。
 *
 * 为什么是面级并查集而不是三角形级 BFS：
 * - 结果等价：阈值判的是「两个相邻面的朝向差」，面级用面积加权法线即可
 * - 更快更稳：48k 三角形只需一次线性扫描 + 并查集，没有队列和重复访问
 * - 确定性：不依赖遍历起点顺序，同一个模型每次跑出的簇完全一致
 */

import type { FaceCluster } from '../types'

export interface ClusterInput {
  partId: string
  /** 每个三角形 9 个 float（3 顶点 × xyz），与 parseCad 的非索引化布局一致 */
  position: Float32Array
  /** 每个三角形 → 本地面序号（-1 表示没有归属） */
  triangleFace: Int32Array
  /** 本地面序号 → 全局 faceIndex（写回 FaceCluster.faceIndices 用） */
  globalFaceOfLocal: number[]
  /** 相邻面法线夹角阈值（度），默认 30 */
  angleDeg?: number
  /** 顶点位置量化精度（小数位），默认 5 —— 同一点在不同三角形里的浮点误差需被抹平 */
  precision?: number
}

export interface ClusterResult {
  clusters: FaceCluster[]
  /** 全局 faceIndex → clusterId */
  clusterOfFace: Map<number, string>
}

function quantKey(x: number, y: number, z: number, precision: number): string {
  return `${x.toFixed(precision)}|${y.toFixed(precision)}|${z.toFixed(precision)}`
}

/**
 * 把一个部件内的 B-rep 面合并成「平滑连通面簇」。
 *
 * 顶点去重靠位置量化：几何是非索引化的，同一个点在不同三角形里是三份独立
 * 数据，必须按坐标归并才能反推邻接。精度 5 位小数在 mm 单位下是 10 微米，
 * 远小于任何 CAD 特征尺寸，又足以吸收三角化产生的浮点抖动。
 */
export function buildFaceClusters(input: ClusterInput): ClusterResult {
  const {
    partId,
    position,
    triangleFace,
    globalFaceOfLocal,
    angleDeg = 30,
    precision = 5,
  } = input

  const triCount = Math.floor(position.length / 9)
  if (triCount === 0) return { clusters: [], clusterOfFace: new Map() }

  let localFaceCount = 0
  for (let t = 0; t < triCount; t++) {
    const f = triangleFace[t]
    if (f >= 0 && f + 1 > localFaceCount) localFaceCount = f + 1
  }
  if (localFaceCount === 0) return { clusters: [], clusterOfFace: new Map() }

  // ---- 1. 顶点位置量化 → 顶点 id ----
  const vertexIds = new Map<string, number>()
  const triVertexIds = new Int32Array(triCount * 3)
  for (let t = 0; t < triCount; t++) {
    const base = t * 9
    for (let k = 0; k < 3; k++) {
      const o = base + k * 3
      const key = quantKey(position[o], position[o + 1], position[o + 2], precision)
      let id = vertexIds.get(key)
      if (id === undefined) {
        id = vertexIds.size
        vertexIds.set(key, id)
      }
      triVertexIds[t * 3 + k] = id
    }
  }

  // ---- 2. 逐面累加面积加权法线 ----
  const faceNormals = new Float64Array(localFaceCount * 3)
  for (let t = 0; t < triCount; t++) {
    const f = triangleFace[t]
    if (f < 0) continue
    const o = t * 9
    const ax = position[o], ay = position[o + 1], az = position[o + 2]
    const bx = position[o + 3], by = position[o + 4], bz = position[o + 5]
    const cx = position[o + 6], cy = position[o + 7], cz = position[o + 8]
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    // 叉积长度即两倍面积，天然带面积权重
    faceNormals[f * 3] += e1y * e2z - e1z * e2y
    faceNormals[f * 3 + 1] += e1z * e2x - e1x * e2z
    faceNormals[f * 3 + 2] += e1x * e2y - e1y * e2x
  }

  const normalized = new Float64Array(localFaceCount * 3)
  for (let f = 0; f < localFaceCount; f++) {
    const x = faceNormals[f * 3], y = faceNormals[f * 3 + 1], z = faceNormals[f * 3 + 2]
    const len = Math.hypot(x, y, z)
    if (len > 1e-12) {
      normalized[f * 3] = x / len
      normalized[f * 3 + 1] = y / len
      normalized[f * 3 + 2] = z / len
    }
  }

  // ---- 3. 并查集 ----
  const parent = new Int32Array(localFaceCount)
  for (let f = 0; f < localFaceCount; f++) parent[f] = f
  const find = (x: number): number => {
    let r = x
    while (parent[r] !== r) r = parent[r]
    while (parent[x] !== r) {
      const next = parent[x]
      parent[x] = r
      x = next
    }
    return r
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb)
  }

  const cosThreshold = Math.cos((Math.max(0, Math.min(180, angleDeg)) * Math.PI) / 180)
  const smooth = (a: number, b: number): boolean => {
    const dot =
      normalized[a * 3] * normalized[b * 3] +
      normalized[a * 3 + 1] * normalized[b * 3 + 1] +
      normalized[a * 3 + 2] * normalized[b * 3 + 2]
    // 退化面（法线长度为 0）一律视为可连通，避免制造孤岛
    if (dot === 0 && normalized[a * 3] === 0 && normalized[b * 3] === 0) return true
    return dot >= cosThreshold
  }

  // ---- 4. 共享边即邻接；法线够平才合并 ----
  const edgeOwner = new Map<number, number>()
  for (let t = 0; t < triCount; t++) {
    const f = triangleFace[t]
    if (f < 0) continue
    const v0 = triVertexIds[t * 3]
    const v1 = triVertexIds[t * 3 + 1]
    const v2 = triVertexIds[t * 3 + 2]
    const verts = [v0, v1, v2]
    for (let e = 0; e < 3; e++) {
      const a = verts[e]
      const b = verts[(e + 1) % 3]
      if (a === b) continue
      const key = a < b ? a * 1e7 + b : b * 1e7 + a
      const owner = edgeOwner.get(key)
      if (owner === undefined) {
        edgeOwner.set(key, f)
      } else if (owner !== f && find(owner) !== find(f) && smooth(owner, f)) {
        union(owner, f)
      }
    }
  }

  // ---- 5. 汇总成簇 ----
  const facesByRoot = new Map<number, number[]>()
  for (let f = 0; f < localFaceCount; f++) {
    const root = find(f)
    const list = facesByRoot.get(root)
    if (list) list.push(f)
    else facesByRoot.set(root, [f])
  }

  const triPerFace = new Int32Array(localFaceCount)
  for (let t = 0; t < triCount; t++) {
    const f = triangleFace[t]
    if (f >= 0) triPerFace[f]++
  }

  const clusters: FaceCluster[] = []
  const clusterOfFace = new Map<number, string>()
  let clusterIndex = 0
  for (const [, locals] of facesByRoot) {
    locals.sort((a, b) => a - b)
    const id = `${partId}:c${clusterIndex++}`
    const faceIndices: number[] = []
    let triTotal = 0
    let nx = 0
    let ny = 0
    let nz = 0
    for (const f of locals) {
      const g = globalFaceOfLocal[f]
      if (typeof g === 'number') {
        faceIndices.push(g)
        clusterOfFace.set(g, id)
      }
      triTotal += triPerFace[f]
      nx += normalized[f * 3] * triPerFace[f]
      ny += normalized[f * 3 + 1] * triPerFace[f]
      nz += normalized[f * 3 + 2] * triPerFace[f]
    }
    const nlen = Math.hypot(nx, ny, nz)
    clusters.push({
      id,
      partId,
      faceIndices,
      triCount: triTotal,
      normal: nlen > 1e-12
        ? [nx / nlen, ny / nlen, nz / nlen]
        : [0, 0, 1],
    })
  }

  return { clusters, clusterOfFace }
}
