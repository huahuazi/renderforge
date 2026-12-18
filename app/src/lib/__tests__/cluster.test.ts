/**
 * 几何连通面簇（cluster.ts）
 *
 * 这个模块在补一个真实用户缺陷：筒身被 CAD 切成 32 条竖面，用户点上去只选中
 * 1/32，视觉上是"碎的小片"。它不是解析 bug，是 B-rep 的真实结构，所以要让
 * 选择层把同一片平滑曲面合并成一个可点的整体。
 *
 * 这里全是纯函数，用合成的圆柱几何测——不依赖 three.js、不依赖 DOM。
 * 合成几何的好处是"正确答案可以手算"：32 段圆柱必然是 32 条侧壁 + 上下盖，
 * 侧壁相邻法线差 11.25°，与盖板差 90°，合并与否可以逐条推出来。
 *
 * 反向守护：如果哪天有人把阈值调成 0（等于不合并）、或者把法线夹角判断写错，
 * 「32 段 → 3 簇」这条会立刻红，而不是等到用户再次点出碎片。
 */
import { describe, it, expect } from 'vitest'
import { buildFaceClusters, type ClusterInput } from '../cluster'

/**
 * 造一个沿 Y 轴、半径 1、高 2 的圆柱（无索引化，每三角形 9 float）。
 *
 * 面划分：侧壁每段一个 B-rep 面（segments 个），顶盖 1 个，底盖 1 个。
 * 这与 STEP 里回转体的实际导出形态一致——也正是用户遇到的那个场景。
 */
function buildCylinder(segments: number, partId = 'p0'): ClusterInput {
  const position: number[] = []
  const triangleFace: number[] = []
  const R = 1
  const H = 1
  const angle = (i: number) => ((i % segments) / segments) * Math.PI * 2
  const ring = (i: number, y: number): [number, number, number] => [
    Math.cos(angle(i)) * R,
    y,
    Math.sin(angle(i)) * R,
  ]

  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number], face: number) => {
    position.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
    triangleFace.push(face)
  }

  // 侧壁：每段 1 个面（2 个三角形），共 segments 个面
  for (let i = 0; i < segments; i++) {
    const b0 = ring(i, -H)
    const b1 = ring(i + 1, -H)
    const t0 = ring(i, H)
    const t1 = ring(i + 1, H)
    pushTri(b0, b1, t1, i)
    pushTri(b0, t1, t0, i)
  }

  // 顶盖：1 个面（segments 个三角形组成的扇形）
  for (let i = 0; i < segments; i++) {
    pushTri([0, H, 0], ring(i, H), ring(i + 1, H), segments)
  }

  // 底盖：1 个面
  for (let i = 0; i < segments; i++) {
    pushTri([0, -H, 0], ring(i + 1, -H), ring(i, -H), segments + 1)
  }

  const faceCount = segments + 2
  return {
    partId,
    position: new Float32Array(position),
    triangleFace: new Int32Array(triangleFace),
    globalFaceOfLocal: Array.from({ length: faceCount }, (_, i) => i),
  }
}

const triCountOf = (input: ClusterInput) => Math.floor(input.position.length / 9)

describe('C1. 空输入与无归属输入不能崩', () => {
  it('空 position 返回空簇', () => {
    const result = buildFaceClusters({
      partId: 'p0',
      position: new Float32Array(0),
      triangleFace: new Int32Array(0),
      globalFaceOfLocal: [],
    })
    expect(result.clusters).toEqual([])
    expect(result.clusterOfFace.size).toBe(0)
  })

  it('所有三角形都没有面归属（-1）时返回空簇', () => {
    const result = buildFaceClusters({
      partId: 'p0',
      position: new Float32Array(9 * 4),
      triangleFace: new Int32Array([-1, -1, -1, -1]),
      globalFaceOfLocal: [],
    })
    expect(result.clusters).toEqual([])
    expect(result.clusterOfFace.size).toBe(0)
  })
})

describe('C2. 32 段圆柱 → 3 个簇（核心用户场景）', () => {
  const input = buildCylinder(32)
  const result = buildFaceClusters(input)

  it('34 个 B-rep 面合并成 3 个簇', () => {
    expect(result.clusters).toHaveLength(3)
  })

  it('侧壁簇 = 32 个面 / 64 个三角形（相邻法线差 11.25°，必须连成一片）', () => {
    const wall = result.clusters.find((c) => c.faceIndices.length === 32)
    expect(wall).toBeDefined()
    expect(wall?.triCount).toBe(64)
  })

  it('顶盖与底盖各自独立成簇（各 1 个面 / 32 个三角形）', () => {
    const caps = result.clusters.filter((c) => c.faceIndices.length === 1)
    expect(caps).toHaveLength(2)
    for (const cap of caps) expect(cap.triCount).toBe(32)
  })

  it('侧壁与盖板不在同一个簇（法线差 90°，绝不能被合并）', () => {
    const wall = result.clusters.find((c) => c.faceIndices.length === 32)
    const topFace = 32
    const bottomFace = 33
    expect(wall?.faceIndices).not.toContain(topFace)
    expect(wall?.faceIndices).not.toContain(bottomFace)
    expect(result.clusterOfFace.get(topFace)).not.toBe(result.clusterOfFace.get(bottomFace))
  })

  it('每个面恰好属于一个簇（34 条映射，无遗漏无重复）', () => {
    expect(result.clusterOfFace.size).toBe(34)
    const collect = result.clusters.flatMap((c) => c.faceIndices)
    expect(collect).toHaveLength(34)
    expect(new Set(collect).size).toBe(34)
  })

  it('clusterOfFace 与 clusters[].faceIndices 互相一致', () => {
    for (const cluster of result.clusters) {
      for (const faceIndex of cluster.faceIndices) {
        expect(result.clusterOfFace.get(faceIndex)).toBe(cluster.id)
      }
    }
  })

  it('簇内三角形总数等于模型总三角形数（不丢面也不重复计）', () => {
    const sum = result.clusters.reduce((acc, c) => acc + c.triCount, 0)
    expect(sum).toBe(triCountOf(input))
  })

  it('簇法线是单位向量', () => {
    for (const cluster of result.clusters) {
      expect(Math.hypot(...cluster.normal)).toBeCloseTo(1, 6)
    }
  })

  it('簇 id 带 partId 前缀，跨部件不会撞号', () => {
    for (const cluster of result.clusters) {
      expect(cluster.id.startsWith('p0:')).toBe(true)
      expect(cluster.partId).toBe('p0')
    }
  })

  it('faceIndices 升序且 id 无重复', () => {
    for (const cluster of result.clusters) {
      const sorted = [...cluster.faceIndices].sort((a, b) => a - b)
      expect(cluster.faceIndices).toEqual(sorted)
    }
    expect(new Set(result.clusters.map((c) => c.id)).size).toBe(result.clusters.length)
  })
})

describe('C3. 分段数不影响结论（16 / 32 / 64 段都要成 3 簇）', () => {
  it.each([16, 32, 64])('%i 段圆柱 → 3 个簇', (segments) => {
    expect(buildFaceClusters(buildCylinder(segments)).clusters).toHaveLength(3)
  })

  it.each([
    [16, 32],
    [32, 64],
    [64, 128],
  ])('%i 段的侧壁簇三角形数 = 段数 × 2 = %i', (segments, expectedTri) => {
    const result = buildFaceClusters(buildCylinder(segments))
    const wall = result.clusters.find((c) => c.faceIndices.length === segments)
    expect(wall?.triCount).toBe(expectedTri)
  })
})

describe('C4. 阈值是真实判据，不是无脑合并', () => {
  it('默认 30° 阈值：11.25° 的相邻面合并成一片', () => {
    expect(buildFaceClusters(buildCylinder(32)).clusters).toHaveLength(3)
  })

  it('阈值降到 10°：11.25° > 10°，32 条侧壁不再合并 → 34 个簇', () => {
    expect(buildFaceClusters({ ...buildCylinder(32), angleDeg: 10 }).clusters).toHaveLength(34)
  })

  it('阈值 0°：只有法线完全一致才合并 → 34 个簇', () => {
    expect(buildFaceClusters({ ...buildCylinder(32), angleDeg: 0 }).clusters).toHaveLength(34)
  })

  it('阈值 180°：所有共享边都连通 → 整个圆柱合并成 1 个簇', () => {
    expect(buildFaceClusters({ ...buildCylinder(32), angleDeg: 180 }).clusters).toHaveLength(1)
  })

  it('阈值越界会被夹住（传 -5 不产生 NaN / 不崩）', () => {
    const result = buildFaceClusters({ ...buildCylinder(32), angleDeg: -5 })
    expect(result.clusters.length).toBeGreaterThan(0)
    expect(result.clusterOfFace.size).toBe(34)
  })
})

describe('C5. 确定性：同一模型每次跑出完全一样的簇', () => {
  it('同输入跑两次，簇的 id / faceIndices / triCount / normal 完全一致', () => {
    const a = buildFaceClusters(buildCylinder(32))
    const b = buildFaceClusters(buildCylinder(32))
    expect(a.clusters).toEqual(b.clusters)
    expect([...a.clusterOfFace.entries()]).toEqual([...b.clusterOfFace.entries()])
  })

  it('三角形顺序不影响合并结果（只影响面内顺序，不影响分组）', () => {
    const input = buildCylinder(32)
    const reversed: ClusterInput = {
      ...input,
      position: new Float32Array(
        Array.from({ length: triCountOf(input) }, (_, i) => triCountOf(input) - 1 - i).flatMap((srcTri) =>
          Array.from(input.position.subarray(srcTri * 9, srcTri * 9 + 9)),
        ),
      ),
      triangleFace: new Int32Array([...input.triangleFace].reverse()),
    }
    const a = buildFaceClusters(input)
    const b = buildFaceClusters(reversed)
    expect(b.clusters).toHaveLength(a.clusters.length)
    const sizeOf = (r: typeof a) => r.clusters.map((c) => c.faceIndices.length).sort((x, y) => x - y)
    expect(sizeOf(b)).toEqual(sizeOf(a))
  })
})

describe('C6. 顶点量化：浮点抖动要被抹平，真实缝隙不能被抹平', () => {
  it('顶点加 1e-7 抖动后仍然成 3 簇（precision=5 足以吸收三角化误差）', () => {
    const input = buildCylinder(32)
    const jittered = new Float32Array(input.position)
    for (let i = 0; i < jittered.length; i++) {
      if (i % 7 === 0) jittered[i] += 1e-7
    }
    expect(buildFaceClusters({ ...input, position: jittered }).clusters).toHaveLength(3)
  })

  it('顶点带 1e-2 级偏移后不再共享边（侧面碎开），说明量化不是无脑合并', () => {
    const input = buildCylinder(32)
    const shifted = new Float32Array(input.position)
    for (let i = 0; i < shifted.length; i++) {
      if (i % 7 === 0) shifted[i] += 1e-2
    }
    const result = buildFaceClusters({ ...input, position: shifted })
    expect(result.clusters.length).toBeGreaterThan(3)
  })

  it('降低精度到 2 位小数会让相邻顶点被误判同一点 → 簇数变少或相等，但不会崩', () => {
    const result = buildFaceClusters({ ...buildCylinder(32), precision: 2 })
    expect(result.clusters.length).toBeGreaterThan(0)
    expect(result.clusterOfFace.size).toBe(34)
  })
})

describe('C7. 两个部件同几何时互不干扰', () => {
  it('不同 partId 跑出的簇 id 前缀不同', () => {
    const a = buildFaceClusters(buildCylinder(32, 'partA'))
    const b = buildFaceClusters(buildCylinder(32, 'partB'))
    expect(a.clusters.every((c) => c.id.startsWith('partA:'))).toBe(true)
    expect(b.clusters.every((c) => c.id.startsWith('partB:'))).toBe(true)
    expect(a.clusters[0].id).not.toBe(b.clusters[0].id)
  })

  it('两个部件的簇数量与三角形数各自独立', () => {
    const a = buildFaceClusters(buildCylinder(32, 'partA'))
    const b = buildFaceClusters(buildCylinder(16, 'partB'))
    expect(a.clusters).toHaveLength(3)
    expect(b.clusters).toHaveLength(3)
    expect(a.clusters.reduce((s, c) => s + c.triCount, 0)).toBe(128)
    expect(b.clusters.reduce((s, c) => s + c.triCount, 0)).toBe(64)
  })
})
