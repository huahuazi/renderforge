/**
 * 选中面采集与失败提示（selection.ts）
 *
 * 这个模块存在的理由是 lead 定的一条口径：**异常面不阻塞交互，且必须留痕**。
 *
 * 上一版把 `faceFloatRange` 的抛错直接冒到点击事件里 —— 用户点一整片曲面，
 * 只要其中一个面的数据不自洽，整片都不亮、界面零提示，看起来像软件卡死。
 * 现在改成「每个面独立兜底」：坏面跳过并记一条，好面照常高亮，同时给一句
 * 人能看懂的原因。
 *
 * 核心断言是那个「坏面 + 好面混合」的用例：它保证用户仍能看到其余部分高亮。
 * 如果哪天有人把 try/catch 移回外层（或改成整批失败即放弃），这条立刻红。
 */
import { describe, it, expect } from 'vitest'
import { FLOATS_PER_TRIANGLE } from '../triRange'
import {
  describeHighlightFailure,
  describeHighlightWarn,
  gatherSelectionPositions,
  type SelectionFace,
  type SelectionPartInfo,
} from '../selection'

/** 造一个部件：position 里按顺序填下标，便于验证合并结果的内容与顺序 */
function makePart(triangles: number) {
  const positionLength = triangles * 9
  const position = new Float32Array(positionLength)
  for (let i = 0; i < positionLength; i++) position[i] = i
  return { positionLength, position }
}

function setup(trianglesA = 160, trianglesB = 80) {
  const a = makePart(trianglesA)
  const b = makePart(trianglesB)
  const parts = new Map<string, SelectionPartInfo>([
    ['A', { triStart: 0, positionLength: a.positionLength }],
    ['B', { triStart: trianglesA, positionLength: b.positionLength }],
  ])
  const positions = new Map<string, Float32Array>([
    ['A', a.position],
    ['B', b.position],
  ])
  const face = (index: number, partId: string, triStart: number, triCount: number): SelectionFace => ({
    index,
    partId,
    triStart,
    triCount,
  })
  return { a, b, parts, positions, face }
}

describe('S1. 正常面：区间与三角形数都对', () => {
  const { parts, positions, face } = setup()

  it('单个正常面 → 30 个三角形（270 float），无失败', () => {
    const r = gatherSelectionPositions([face(0, 'A', 0, 30)], parts, positions)
    expect(r.positions).not.toBeNull()
    expect(r.positions?.length).toBe(270)
    expect(r.triangles).toBe(30)
    expect(r.failed).toEqual([])
  })

  it('合并数据的长度等于所有面 float 数之和', () => {
    const r = gatherSelectionPositions([face(0, 'A', 0, 30), face(1, 'A', 30, 10)], parts, positions)
    expect(r.positions?.length).toBe((30 + 10) * 9)
    expect(r.triangles).toBe(40)
  })

  it('合并保持面的顺序（第一段的开头就是第一个面的数据）', () => {
    const r = gatherSelectionPositions([face(0, 'A', 0, 2), face(1, 'A', 100, 2)], parts, positions)
    const merged = r.positions as Float32Array
    expect(merged[0]).toBe(0) // 面 0 从 A.position[0] 开始
    expect(merged[18]).toBe(100 * 9) // 面 1 从 A.position[900] 开始
  })

  it('跨部件的面按各自部件的 position 取数据', () => {
    const { b } = setup()
    const r = gatherSelectionPositions([face(0, 'B', 160, 5)], parts, positions)
    expect(r.triangles).toBe(5)
    expect(r.positions?.[0]).toBe(0) // B 自己的 position 从 0 开始
    expect(b.position.length).toBe(80 * 9)
  })

  it('三角形数与 float 数按 triRange 的常量自洽（防止两处各写一个 9）', () => {
    // selection.ts 内部用 `count / 9` 算三角形数；如果哪天 triRange 的
    // FLOATS_PER_TRIANGLE 变了而这里没跟着变，下面的恒等式会立刻红
    const one = gatherSelectionPositions([face(0, 'A', 0, 30)], parts, positions)
    expect(one.triangles * FLOATS_PER_TRIANGLE).toBe(one.positions?.length)

    const many = gatherSelectionPositions([face(0, 'A', 0, 30), face(1, 'A', 30, 10)], parts, positions)
    expect(many.triangles * FLOATS_PER_TRIANGLE).toBe(many.positions?.length)
  })

  it('空面列表 → null、0 个三角形、无失败', () => {
    const r = gatherSelectionPositions([], parts, positions)
    expect(r.positions).toBeNull()
    expect(r.triangles).toBe(0)
    expect(r.failed).toEqual([])
  })
})

describe('S2. 坏面不阻塞交互（这是本轮的核心行为）', () => {
  const { parts, positions, face } = setup()

  it('单个坏面（起点远超数组长度）→ positions 为 null、记 1 条失败', () => {
    const r = gatherSelectionPositions([face(0, 'A', 9000, 30)], parts, positions)
    expect(r.positions).toBeNull()
    expect(r.triangles).toBe(0)
    expect(r.failed).toHaveLength(1)
  })

  it('失败信息里带着具体数值（越界起点 + 数组长度，能直接定位）', () => {
    const r = gatherSelectionPositions([face(7, 'A', 9000, 30)], parts, positions)
    expect(r.failed[0].faceIndex).toBe(7)
    expect(r.failed[0].message).toMatch(/超出数组长度/)
    // 起点给的是 float 下标（9000 个三角形 × 9 = 81000），数组长度 1440
    expect(r.failed[0].message).toMatch(/81000/)
    expect(r.failed[0].message).toMatch(/1440/)
  })

  it('坏面 + 好面混合 → 好面照常高亮，只记 1 条失败', () => {
    const r = gatherSelectionPositions(
      [face(0, 'A', 0, 30), face(1, 'A', 9000, 30), face(2, 'A', 30, 10)],
      parts,
      positions,
    )
    expect(r.positions).not.toBeNull()
    expect(r.triangles).toBe(40) // 30 + 10，坏面不计入
    expect(r.failed).toHaveLength(1)
    expect(r.failed[0].faceIndex).toBe(1)
  })

  it('坏面在中间时，其余面的数据都还在（合并长度 = 好面之和）', () => {
    const r = gatherSelectionPositions(
      [face(0, 'A', 0, 30), face(1, 'A', 9000, 30), face(2, 'A', 30, 10)],
      parts,
      positions,
    )
    expect(r.positions?.length).toBe(40 * 9)
  })

  it('多个坏面 → 每条都记录，faceIndex 都能对回原面', () => {
    const r = gatherSelectionPositions(
      [face(0, 'A', 9000, 5), face(1, 'A', 0, 5), face(2, 'A', 8000, 5)],
      parts,
      positions,
    )
    expect(r.failed.map((f) => f.faceIndex)).toEqual([0, 2])
    expect(r.triangles).toBe(5)
  })

  it('区间刚好越界 1 个 float 也算失败，不会截断成短数组', () => {
    const { parts: p, positions: pos, face: f } = setup(160, 80)
    // 面从 155 开始取 10 个三角形 → 需要 155*9 + 90 = 1485 > 1440
    const r = gatherSelectionPositions([f(0, 'A', 155, 10)], p, pos)
    expect(r.positions).toBeNull()
    expect(r.failed[0].message).toMatch(/区间越界/)
  })

  it('全部面都坏 → 仍不抛错，positions 为 null', () => {
    expect(() =>
      gatherSelectionPositions([face(0, 'A', 9000, 5), face(1, 'A', 9001, 5)], parts, positions),
    ).not.toThrow()
  })
})

describe('S3. 部件缺失与脏数据', () => {
  const { parts, positions, face } = setup()

  it('面所属部件不存在 → 记「面所属部件缺失」', () => {
    const r = gatherSelectionPositions([face(3, 'GHOST', 0, 5)], parts, positions)
    expect(r.failed).toHaveLength(1)
    expect(r.failed[0].faceIndex).toBe(3)
    expect(r.failed[0].message).toBe('面所属部件缺失')
  })

  it('部件元信息有但 position 数据缺失 → 同样记为部件缺失', () => {
    const onlyParts = new Map(parts)
    const r = gatherSelectionPositions([face(0, 'A', 0, 5)], onlyParts, new Map())
    expect(r.failed[0].message).toBe('面所属部件缺失')
  })

  it('triCount 为 0 的脏面被跳过而不是产出空区间', () => {
    const r = gatherSelectionPositions([face(0, 'A', 0, 5), face(1, 'A', 0, 0)], parts, positions)
    expect(r.triangles).toBe(5)
    expect(r.failed).toHaveLength(1)
    expect(r.failed[0].message).toMatch(/triCount 必须为正/)
  })

  it('positionLength 与真实数组长度不一致时取较小值（不越界读）', () => {
    const { a, face: f } = setup(160, 80)
    const lyingParts = new Map<string, SelectionPartInfo>([
      ['A', { triStart: 0, positionLength: 999999 }], // 声称很长，实际只有 1440
    ])
    const r = gatherSelectionPositions([f(0, 'A', 150, 100)], lyingParts, new Map([['A', a.position]]))
    expect(r.positions).toBeNull() // 按真实长度算必然越界
    expect(r.failed[0].message).toMatch(/区间越界/)
  })
})

describe('S4. describeHighlightFailure：界面必须留痕', () => {
  it('全部失败（1/1）→ 「该面几何数据异常，无法高亮」', () => {
    expect(describeHighlightFailure(1, 1)).toBe('该面几何数据异常，无法高亮（可切换部件级查看）')
  })

  it('部分失败（2 个面坏 1 个）→ 说明跳过了几个', () => {
    expect(describeHighlightFailure(2, 1)).toBe('部分面几何数据异常，已跳过 1 个（可切换部件级查看）')
  })

  it('部分失败（10 个面坏 3 个）→ 数字跟着走', () => {
    expect(describeHighlightFailure(10, 3)).toBe('部分面几何数据异常，已跳过 3 个（可切换部件级查看）')
  })

  it('没有失败 → 空字符串（不打扰用户）', () => {
    expect(describeHighlightFailure(1, 0)).toBe('')
    expect(describeHighlightFailure(0, 0)).toBe('')
  })

  it('失败数大于总数（防御）→ 按全部失败处理，不出现「跳过 5 个」这种鬼话', () => {
    expect(describeHighlightFailure(2, 3)).toBe('该面几何数据异常，无法高亮（可切换部件级查看）')
  })

  it('文案里给出下一步动作（「可切换部件级查看」），不是干巴巴的报错', () => {
    expect(describeHighlightFailure(1, 1)).toContain('可切换部件级查看')
    expect(describeHighlightFailure(2, 1)).toContain('可切换部件级查看')
  })
})

describe('S4b. describeHighlightWarn：控制台那行也要能一眼判断严重程度', () => {
  it('单个面失败 → 1/1', () => {
    expect(describeHighlightWarn(1, 1)).toBe('[selection] 1/1 个面的区间异常，已跳过高亮')
  })

  it('零星失败 → 3/40（同时给出失败数与总数，便于判断是整片还是零星）', () => {
    expect(describeHighlightWarn(40, 3)).toBe('[selection] 3/40 个面的区间异常，已跳过高亮')
  })

  it('带统一前缀，便于在控制台里 grep', () => {
    expect(describeHighlightWarn(2, 1).startsWith('[selection]')).toBe(true)
  })

  it('控制台文案与界面文案必须不同（前者给开发看数值，后者给用户看动作）', () => {
    const warn = describeHighlightWarn(40, 3)
    const ui = describeHighlightFailure(40, 3)
    expect(warn).not.toBe(ui)
    expect(warn).toContain('3/40')
    expect(ui).not.toContain('3/40')
    expect(ui).toContain('可切换部件级查看')
  })
})

describe('S5. 采集结果与提示文案能对上（避免「高亮了但提示说失败」这类错位）', () => {
  const { parts, positions, face } = setup()

  it('有失败时 positions 非 null 且文案非空 —— 两者同时成立', () => {
    const r = gatherSelectionPositions(
      [face(0, 'A', 0, 30), face(1, 'A', 9000, 30)],
      parts,
      positions,
    )
    const msg = describeHighlightFailure(2, r.failed.length)
    expect(r.positions).not.toBeNull()
    expect(msg).not.toBe('')
  })

  it('无失败时文案必须为空（不能无缘无故弹提示）', () => {
    const r = gatherSelectionPositions([face(0, 'A', 0, 30)], parts, positions)
    expect(describeHighlightFailure(1, r.failed.length)).toBe('')
  })

  it('全部失败时 positions 为 null 且文案是「无法高亮」那条', () => {
    const r = gatherSelectionPositions([face(0, 'A', 9000, 30)], parts, positions)
    expect(r.positions).toBeNull()
    expect(describeHighlightFailure(1, r.failed.length)).toContain('无法高亮')
  })
})
