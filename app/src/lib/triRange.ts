/**
 * 三角形布局与取片区间
 *
 * 存在的唯一理由：`position` 是「每三角形 9 个 float」（3 顶点 × xyz）这一
 * 约定，曾经被 `highlightFace` 按「每三角形 3 个」算过，导致 88.8% 的面高亮
 * 区域跑到面外、起点落在三角形中间，用户看到的是散落的碎三角。
 *
 * 那次事故的根源是这段算术藏在 `Viewer` 的私有方法里，而 `Viewer` 需要
 * WebGL 上下文才能构造，node 下无法写断言 —— 于是「9 vs 3」这种一位数字
 * 的错误只能靠人眼。所以把它提成纯函数放在这里：零依赖、可直接断言。
 *
 * 越界一律抛错，不静默截断：静默截断的后果是「某个面不高亮但没人知道」，
 * 和上面那次事故是同一类失败模式。
 */

/** 每个三角形占用的 float 数量：3 顶点 × (x, y, z) */
export const FLOATS_PER_TRIANGLE = 9

export interface FaceFloatRange {
  /** position 数组中的起始 float 下标（含） */
  start: number
  /** 需要的 float 数量，必为 FLOATS_PER_TRIANGLE 的整数倍 */
  count: number
}

/**
 * 计算某个面在所属部件 `position` 数组里的 float 区间。
 *
 * @param face           面的三角形范围（triStart 是全局三角形序号）
 * @param partTriStart   所属部件的全局三角形起点
 * @param positionLength 所属部件 position 数组长度（上界校验用）
 * @throws Error 参数不自洽（NaN、非正三角形数、起点越界、区间越界）时抛出，
 *         调用方不要吞掉——这说明上游几何数据或布局约定出了问题
 */
export function faceFloatRange(
  face: { triStart: number; triCount: number },
  partTriStart: number,
  positionLength: number,
): FaceFloatRange {
  if (!Number.isFinite(face.triStart) || !Number.isFinite(face.triCount)) {
    throw new Error(`faceFloatRange: 面参数非法（triStart=${face.triStart}, triCount=${face.triCount}）`)
  }
  if (!Number.isFinite(partTriStart) || !Number.isFinite(positionLength)) {
    throw new Error('faceFloatRange: partTriStart / positionLength 非法')
  }
  if (face.triCount <= 0) {
    throw new Error(`faceFloatRange: triCount 必须为正，实际 ${face.triCount}`)
  }

  const localStartTri = face.triStart - partTriStart
  if (localStartTri < 0) {
    throw new Error(
      `faceFloatRange: 面起点 ${face.triStart} 早于部件起点 ${partTriStart}`,
    )
  }

  const start = localStartTri * FLOATS_PER_TRIANGLE
  const count = face.triCount * FLOATS_PER_TRIANGLE
  if (start >= positionLength) {
    throw new Error(`faceFloatRange: 起点 ${start} 超出数组长度 ${positionLength}`)
  }
  if (start + count > positionLength) {
    throw new Error(
      `faceFloatRange: 区间越界（start=${start}, count=${count}, 长度=${positionLength}）`,
    )
  }

  return { start, count }
}
