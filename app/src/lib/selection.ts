/**
 * 选中面的几何采集
 *
 * 把「一组面 → 一段合并后的 position 数据」这段逻辑从 `Viewer` 里拿出来：
 * 一是它要能对坏数据做兜底（跳过坏面、其余照常高亮），二是兜底行为必须可
 * 断言 —— 上一轮那个「每面少 1 个三角形」的 off-by-one 就是不可测算术造成的。
 *
 * 兜底策略（与 lead 定的口径一致）：
 * - 单个面越界 → 跳过它并记一条失败，别的面继续
 * - 全部失败 → 返回 null，调用方不高亮，但必须把原因告诉用户
 * - 绝不上抛到点击事件里：那样用户看到的是「点了没反应」，比少画一个面更糟
 */

import { faceFloatRange } from './triRange'

export interface SelectionFace {
  /** 全局 faceIndex，用于把失败信息对回到具体面 */
  index: number
  partId: string
  triStart: number
  triCount: number
}

export interface SelectionPartInfo {
  /** 该部件的全局三角形起点 */
  triStart: number
  /** 该部件 position 数组长度（上界校验用） */
  positionLength: number
}

export interface SelectionGatherResult {
  /** 合并后的 position 数据；全部面都失败时为 null */
  positions: Float32Array | null
  /** 覆盖的三角形数量 */
  triangles: number
  /** 被跳过的面及原因（原始 Error.message，已带具体数值） */
  failed: Array<{ faceIndex: number; message: string }>
}

/**
 * 把若干面在各自部件里的 position 片段合并成一段连续数据。
 *
 * 每个面独立 try/catch：一个面的数据坏了不该连累整簇高亮 —— 用户点的是
 * 「一整片曲面」，坏一个面就整片不亮，看起来像更严重的故障。
 */
export function gatherSelectionPositions(
  faces: SelectionFace[],
  parts: Map<string, SelectionPartInfo>,
  positions: Map<string, Float32Array>,
): SelectionGatherResult {
  const chunks: Float32Array[] = []
  const failed: Array<{ faceIndex: number; message: string }> = []
  let total = 0
  let triangles = 0

  for (const face of faces) {
    const part = parts.get(face.partId)
    const position = positions.get(face.partId)
    if (!part || !position) {
      failed.push({ faceIndex: face.index, message: '面所属部件缺失' })
      continue
    }

    let range: { start: number; count: number }
    try {
      range = faceFloatRange(face, part.triStart, Math.min(part.positionLength, position.length))
    } catch (e) {
      failed.push({
        faceIndex: face.index,
        message: e instanceof Error ? e.message : String(e),
      })
      continue
    }

    chunks.push(position.subarray(range.start, range.start + range.count))
    total += range.count
    triangles += range.count / 9
  }

  if (total === 0) {
    return { positions: null, triangles: 0, failed }
  }

  const merged = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return { positions: merged, triangles, failed }
}

/**
 * 高亮降级时写进 console 的第一段文案。
 *
 * 单独提出来是为了能断言：控制台提示如果只写在 `Viewer` 里，就没人能保证
 * 它包含足够的定位信息（多少次失败 / 总共多少个面）。
 */
export function describeHighlightWarn(totalFaces: number, failedCount: number): string {
  return `[selection] ${failedCount}/${totalFaces} 个面的区间异常，已跳过高亮`
}

/**
 * 高亮失败时展示给用户的短提示。
 *
 * 只进 console 是不够的：界面上用户仍然只感觉到「点不动」，而建模工具里
 * 「点不动」会被理解成软件卡死。给他一句原因，他知道是数据问题而不是卡死。
 */
export function describeHighlightFailure(totalFaces: number, failedCount: number): string {
  if (failedCount <= 0) return ''
  if (failedCount >= totalFaces) {
    return '该面几何数据异常，无法高亮（可切换部件级查看）'
  }
  return `部分面几何数据异常，已跳过 ${failedCount} 个（可切换部件级查看）`
}
