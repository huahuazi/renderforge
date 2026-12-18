import { maskHex } from './studio'
/**
 * 条件包打包导出
 *
 * 把同机位的六张通道图 + metadata.json 压成一个 ZIP，交给下游
 * 生图/材质/质检流水线消费。PNG 自身已压缩，故整包使用 store 模式
 * （level 0）以获得最快速度与最小的内存占用。
 */

import { zipSync, strToU8 } from 'fflate'
import type { Zippable } from 'fflate'
import { CHANNEL_META, type CameraState, type ChannelId, type PartInfo } from '../types'

/** 通道用途说明，写进 metadata.channels[].usage */
const CHANNEL_USAGE: Record<ChannelId, string> = {
  beauty: 'PBR 着色成品参考图：给模型看「应该长成什么样」，控制光照方向、材质质感与整体调性。',
  depth: '线性深度图（灰度，近白远黑）：约束透视与前后遮挡关系，避免生成出错误的空间层次。',
  normal: '视空间法线图（RGB 编码）：锁死曲面走向与倒角，防止 AI 把平面画出鼓包或把圆角画平。',
  mask: '部件分割掩膜（按部件上色，背景纯黑）：用于局部重绘、区域约束与部件级替换。',
  albedo: '纯反照率图（无光照、无阴影）：只表达固有色，供材质替换与贴图对齐使用。',
  edge: '轮廓与曲率线（Sobel 二值图）：强化结构边界，帮助模型守住筋线、开孔与台阶。',
}

export const CONDITION_PACK_CHANNELS: ChannelId[] = ['beauty', 'depth', 'normal', 'mask', 'albedo', 'edge']

export interface ConditionPackInput {
  /** 原始模型文件名，例如 as1-oc-214.stp */
  fileName: string
  /** 通道图尺寸 */
  canvasWidth: number
  canvasHeight: number
  snapshot?: { id: string; scene: unknown }
  camera: CameraState
  /** 当前机位标签（如「45° 主视」），可为空 */
  cameraLabel: string
  parts: PartInfo[]
  faceCount: number
  triangles: number
  bboxSize: [number, number, number] | null
  /** 通道 id → dataURL */
  channels: Partial<Record<ChannelId, string>>
}

export interface ConditionPackResult {
  blob: Blob
  fileName: string
  /** 实际打进包的通道 */
  included: ChannelId[]
  /** 因为载荷为空被跳过的通道（同时会出现在 metadata.missingChannels 里） */
  skipped: ChannelId[]
}

function pad2(v: number): string {
  return v < 10 ? `0${v}` : String(v)
}

/** 本地时间戳：20250101-093015 */
export function packTimestamp(date = new Date()): string {
  const y = date.getFullYear()
  const m = pad2(date.getMonth() + 1)
  const d = pad2(date.getDate())
  const hh = pad2(date.getHours())
  const mm = pad2(date.getMinutes())
  const ss = pad2(date.getSeconds())
  return `${y}${m}${d}-${hh}${mm}${ss}`
}

export function baseNameOf(fileName: string): string {
  const trimmed = (fileName || 'model').replace(/\.[^./\\]+$/, '')
  return trimmed.replace(/[\\/:*?"<>|\s]+/g, '_') || 'model'
}

export function conditionPackFileName(fileName: string, date = new Date()): string {
  return `${baseNameOf(fileName)}_condition-pack_${packTimestamp(date)}.zip`
}

/**
 * dataURL → 二进制。
 * - 非 dataURL / 缺逗号 → 抛错（那是调用方的 bug，不该被静默吞掉）
 * - 载荷为空 → 返回 0 长度数组，由 buildConditionPack 决定是跳过还是报错
 */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',')
  if (!dataUrl.startsWith('data:') || comma < 0) {
    throw new Error('通道图不是有效 dataURL，无法打包')
  }
  const meta = dataUrl.slice(5, comma)
  const isBase64 = /;base64/i.test(meta)
  const payload = dataUrl.slice(comma + 1)
  if (!isBase64) return new TextEncoder().encode(decodeURIComponent(payload))

  const binary = atob(payload)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function buildMetadata(input: ConditionPackInput, included: ChannelId[]): string {
  const partSummaries = input.parts.map((p) => ({
    id: p.id,
    maskColor: maskHex(p.meshIndex),
    name: p.name,
    color: p.color,
    faceCount: p.faceCount,
    triCount: p.triCount,
    visible: p.visible,
  }))

  const doc = {
    schema: 'renderforge.condition-pack/1',
    generator: 'RenderForge',
    exportedAt: new Date().toISOString(),
    sourceFile: input.fileName,
    snapshot: input.snapshot,
    camera: {
      ...input.camera,
      preset: input.cameraLabel || null,
      position: input.camera.position,
      target: input.camera.target,
      fov: input.camera.fov,
      near: input.camera.near,
      far: input.camera.far,
    },
    canvas: {
      width: input.canvasWidth,
      height: input.canvasHeight,
      pixelAligned:
        included.length === CONDITION_PACK_CHANNELS.length &&
        included.every((id) => validPngSize(input.channels[id]!, input.canvasWidth, input.canvasHeight)),
    },
    model: {
      parts: input.parts.length,
      faces: input.faceCount,
      triangles: input.triangles,
      bboxSize: input.bboxSize,
      partList: partSummaries,
    },
    channels: included.map((id) => ({
      id,
      file: `${id}.png`,
      label: CHANNEL_META[id].label,
      hint: CHANNEL_META[id].hint,
      usage: CHANNEL_USAGE[id],
    })),
    missingChannels: CONDITION_PACK_CHANNELS.filter((id) => !included.includes(id)),
  }

  return JSON.stringify(doc, null, 2)
}

/**
 * 打包（同步）。返回 Blob 与最终文件名。
 *
 * 0 字节的通道（dataURL 载荷为空）直接跳过，不进 ZIP、也计入
 * metadata.missingChannels —— 往里写一个空 PNG 只会让下游拿到坏图。
 */
export function buildConditionPack(input: ConditionPackInput): ConditionPackResult {
  const files: Zippable = {}
  const included: ChannelId[] = []
  const skipped: ChannelId[] = []

  for (const id of CONDITION_PACK_CHANNELS) {
    const url = input.channels[id]
    if (!url) continue
    const bytes = dataUrlToBytes(url)
    if (bytes.length === 0) {
      skipped.push(id)
      continue
    }
    if (input.snapshot && !validPngSize(url, input.canvasWidth, input.canvasHeight))
      throw Error(`通道 ${id} 尺寸不一致，请重新渲染`)
    files[`${id}.png`] = [bytes, { level: 0 }]
    included.push(id)
  }

  if (included.length === 0) {
    throw new Error('还没有生成任何通道图，请先点「导出六通道」')
  }

  if (input.snapshot && included.length !== 6) throw Error('六通道不完整，请重新渲染')
  files['metadata.json'] = [strToU8(buildMetadata(input, included)), { level: 0 }]

  const zipped = zipSync(files, { level: 0 })
  const blob = new Blob([zipped], { type: 'application/zip' })

  return {
    blob,
    fileName: conditionPackFileName(input.fileName),
    included,
    skipped,
  }
}

/** 触发浏览器下载。 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function validPngSize(url: string, w: number, h: number) {
  if (!url.startsWith('data:image/png;base64,')) return false
  try {
    const bytes = Uint8Array.from(atob(url.slice(22, 54)), (c) => c.charCodeAt(0)),
      v = new DataView(bytes.buffer)
    return (
      v.getUint32(0) === 0x89504e47 &&
      v.getUint32(12) === 0x49484452 &&
      v.getUint32(16) === w &&
      v.getUint32(20) === h
    )
  } catch {
    return false
  }
}
