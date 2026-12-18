import { Vector3, Box3, BufferAttribute } from 'three'
import {
  CAMERA_PRESETS,
  MATERIAL_PRESETS,
  guessPresetByColor,
  presetById,
  type CameraState,
  type PartInfo,
  type PickMode,
  type Selection,
} from '../types'
import type { ParsedModel } from './parseCad'
import type { ResolutionId } from './provider'

export type Vec = [number, number, number]
export type Finish = {
  color?: string
  preset?: string
  roughness?: number
  metalness?: number
  grain?: number
  texture?: string
}
export type Paint = {
  surfaces: Record<string, Finish>
  details: Record<string, { target: Selection; color: string }>
}
export type Variant = { id: string; name: string; paint: Paint }
export type Shot = { id: string; label: string; dir?: Vec; camera?: CameraState }
export interface Light {
  name: string
  background: string
  exposure: number
  key: number
  angle: number
  rotation: number
  shadow: number
  softness: number
  reflection: number
  hdr?: string
  backdrop?: string
  tint: string
}
export const lights: Light[] = [
  ['柔光摄影棚', '#edf1f6', 1.08, 2.0, 35, 0, 0.22, 4, 0, '#fffcf6'],
  ['金属高光棚', '#dce4ee', 1.14, 3.5, -45, 65, 0.36, 2, 0.15, '#edf5ff'],
  ['暗调轮廓光', '#18202e', 0.9, 4, 142, 160, 0.5, 2, 0.22, '#aacdff'],
  ['自然窗光', '#f4efe7', 1.15, 2.6, -60, 230, 0.24, 5, 0.05, '#ffe3c9'],
  ['室外日光', '#dfeaf6', 1.32, 3.5, 80, 300, 0.42, 1, 0, '#fff7e8'],
].map(
  ([name, background, exposure, key, angle, rotation, shadow, softness, reflection, tint]) =>
    ({ name, background, exposure, key, angle, rotation, shadow, softness, reflection, tint }) as Light,
)
export interface Frame {
  paint: Paint
  hidden: string[]
  light: Light
  camera?: CameraState
  view: string
  explode: number
  cut: 'off' | 'X' | 'Y' | 'Z'
  plane: number
  positions: Vec[]
  front: Vec
  up: Vec
  dimensions: boolean
  unit: string
  locked: boolean
}
export interface Ai {
  mode: 'exact' | 'enhance' | 'creative' | 'part' | 'shadow'
  style: 'scene' | 'white-background'
  /** 实景摄影自动多角度：按场景预设机位逐场景生成多个角度；缺省视为开启 */
  sceneAngles?: boolean
  scene: string
  white: string
  description: string
  extra: string
  resolution: ResolutionId
  rate: number
  override: string
}
export interface Output {
  ratio: string
  size: number
  format: 'png' | 'jpeg' | 'webp'
  background: 'studio' | 'white' | 'transparent' | 'custom'
  bg: string
  padding: number
  trim: boolean
  mark: string
  template: string
  logo: boolean
  x: number
  y: number
  scale: number
  guide: boolean
}
export interface Result {
  id: string
  url: string
  before?: string
  mask?: string
  hitMap?: string
  name: string
  prompt: string
  note: string
  when: number
  frame: Frame
  ai: Ai
  output: Output
  sourceCount: number
  sources?: string[]
  targets: string[]
  fixed: boolean
  partNames?: Record<number, string>
  partIds?: Record<number, string>
}
export interface Batch {
  variants: string[]
  angles: string[]
  scenes: string[]
  lamps: string[]
}
export interface Project {
  example?: 'lamp'
  batch?: Batch
  id: string
  name: string
  files: File[]
  time: number
  frame: Frame
  variants: Variant[]
  shots: Shot[]
  groups: { name: string; ids: string[] }[]
  ai: Ai
  output: Output
  results: Result[]
  versions: { name: string; frame: Frame }[]
}
export interface Brand {
  colors: string[]
  logo?: string
  backgrounds: string[]
}
export const uid = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
export const emptyPaint = (): Paint => ({ surfaces: {}, details: {} })
export const defaults = (): Frame => ({
  paint: emptyPaint(),
  hidden: [],
  light: lights[0],
  view: '45° 主视',
  explode: 0,
  cut: 'off',
  plane: 50,
  positions: [],
  front: [0, 0, 1],
  up: [0, 1, 0],
  dimensions: false,
  unit: 'mm',
  locked: false,
})
export function newProject(file: File, id: string): Project {
  return {
    id,
    name: file.name.replace(/\.[^.]+$/, ''),
    files: [file],
    time: Date.now(),
    frame: defaults(),
    shots: [],
    groups: [],
    versions: [],
    variants: [],
    results: [],
    ai: {
      mode: 'enhance',
      style: 'white-background',
      sceneAngles: true,
      resolution: 'standard',
      scene: '',
      white: '',
      description: '',
      extra: '',
      rate: 0,
      override: '',
    },
    output: {
      ratio: '1:1',
      format: 'png',
      size: 1536,
      background: 'studio',
      bg: '#ffffff',
      padding: 8,
      trim: false,
      mark: '',
      template: '{sku}_{配色}_{机位}_{序号}',
      logo: false,
      x: 85,
      y: 90,
      scale: 16,
      guide: false,
    },
  }
}
export const full = (s: Selection) => s.kind === 'part' || s.kind === 'solid'
export const whole = (p: PartInfo): Selection => ({
  kind: p.kind === 'solid' ? 'solid' : 'part',
  partId: p.id,
})
export const entityKey = (s: Selection) =>
  s.partId + ':' + (s.kind === 'face' ? 'f' + s.faceIndex : 'index' in s ? s.kind + s.index : 'p')

// Tree and box selections can contain whole parts even while the viewport is in face mode.
export function selectionForMode(items: Selection[], mode: PickMode, smooth: boolean): Selection[] {
  const compatible = items.filter((s) => (mode === 'solid' ? full(s) : s.kind === mode))
  if (mode !== 'face' || smooth) return compatible
  return compatible.map((s) =>
    s.kind === 'face' && s.faceIndices.length > 1 ? { ...s, faceIndices: [s.faceIndex] } : s,
  )
}

export function selectionLabel(items: Selection[], part?: PartInfo) {
  const first = items[0]
  if (!first || !part) return ''
  if (items.length === 1) {
    if (first.kind === 'face')
      return first.faceIndices.length === 1
        ? `面 #${first.faceIndex - part.faceStart + 1}`
        : `${first.faceIndices.length} 个面`
    if ('index' in first) return `${first.kind === 'vertex' ? '点' : '线'} #${first.index + 1}`
    return '整件'
  }
  if (items.every((s) => s.kind === 'face'))
    return `${new Set(items.flatMap((s) => s.faceIndices)).size} 个面`
  if (items.every(full)) return `${items.length} 个部件`
  return `${items.length} 项${items.some(full) ? '（含整件）' : ''}`
}

export function alter(paint: Paint, selected: Selection[], patch: Finish | null) {
  const surfaces = { ...paint.surfaces },
    details = { ...paint.details }
  for (const s of selected) {
    if (full(s)) {
      if (patch) surfaces[s.partId] = { ...surfaces[s.partId], ...patch }
      else {
        delete surfaces[s.partId]
        for (const [k, d] of Object.entries(details)) if (d.target.partId === s.partId) delete details[k]
      }
    } else
      for (const target of s.kind === 'face'
        ? s.faceIndices.map((i) => ({ ...s, faceIndex: i, faceIndices: [i] }))
        : [s]) {
        if (patch?.color) details[entityKey(target)] = { target, color: patch.color }
        else if (!patch) delete details[entityKey(target)]
      }
  }
  return { surfaces, details }
}
export function surface(p: PartInfo, paint: Paint) {
  const s = paint.surfaces[p.id] || {}
  const preset = presetById(s.preset || '') || guessPresetByColor(p.color)
  return {
    ...preset,
    color: p.color,
    ...s,
    roughness: s.roughness ?? preset.roughness,
    metalness: s.metalness ?? preset.metalness,
    preset: preset.id,
  }
}
export function family(p: PartInfo) {
  return p.name
    .replace(/(?:\s*·\s*\d+|[.:]\d+|\s*\(\d+\))$/, '')
    .trim()
    .toLowerCase()
}
export function recommend(p: PartInfo) {
  const key = (
    [
      [/bolt|nut|screw|shaft|rod|螺[母栓丝钉]|轴|钢/i, 'brushed-steel'],
      [/seal|rubber|gasket|橡胶|密封/i, 'rubber'],
      [/glass|玻璃/i, 'glass'],
      [/wood|木/i, 'wood'],
      [/铜|brass/i, 'brass'],
      [/bracket|plate|alum|铝|支架/i, 'brushed-alu'],
      [/塑料|plastic|abs/i, 'matte-plastic'],
    ] as const
  ).find(([re]) => re.test(p.name))
  return presetById(key?.[1] || '') || guessPresetByColor(p.color)
}
export function shareVariants(p: Project, all: boolean) {
  const paint = p.frame.paint
  const current = p.variants.find((variant) => variant.paint === paint)
  return [
    { name: current?.name || '当前配色', paint },
    ...(all ? p.variants.filter((variant) => variant.paint !== paint) : []),
  ]
}
export function sampleVariants(parts: PartInfo[]): Variant[] {
  return [
    ['深海蓝', '#234363', '#13878c', '#e8ad65'],
    ['极地银', '#aab7c4', '#536779', '#e2e8ed'],
    ['暖砂橙', '#363b46', '#dd7131', '#d3d6d9'],
  ].map(([name, base, accent, bolt]) => {
    const paint = emptyPaint()
    for (const p of parts) {
      const plate = /plate/.test(p.name),
        bracket = /bracket/.test(p.name),
        rod = /rod/.test(p.name)
      paint.surfaces[p.id] = {
        color: plate ? base : bracket ? accent : rod ? '#bccacf' : bolt,
        preset: plate ? 'anodized' : bracket ? 'metallic-paint' : rod ? 'brushed-steel' : 'polished-alu',
      }
    }
    return { id: uid(), name, paint }
  })
}
export function styleLamp(parts: PartInfo[]): Variant[] {
  const names = [
    '防滑脚垫',
    '底座',
    '底座斜肩',
    '装饰圈',
    '支柱座',
    '灯杆',
    '灯头',
    '柔光板',
    '灯罩下沿',
    '灯罩',
    '灯罩上沿',
    '顶盖',
    '顶钮',
    '开关座',
    '开关',
  ]
  for (const p of parts) p.name = names[p.meshIndex] || p.name
  return [
    ['松针绿', '#205954', '#d8a65a'],
    ['奶油白', '#f2e7d5', '#b79169'],
    ['陶土红', '#af4935', '#eab882'],
  ].map(([name, shell, metal]) => {
    const paint = emptyPaint()
    for (const p of parts) {
      const i = p.meshIndex
      paint.surfaces[p.id] =
        i === 0
          ? { preset: 'rubber', color: '#25272b' }
          : i === 7
            ? { preset: 'matte-plastic', color: '#fff4d2' }
            : [1, 2, 4, 9, 12, 14].includes(i)
              ? { preset: 'powder-coat', color: shell }
              : { preset: 'brass', color: metal }
    }
    return { id: uid(), name, paint }
  })
}
export function views(frame: Frame): Shot[] {
  const front = new Vector3(...frame.front).normalize(),
    right = new Vector3(...frame.up).cross(front).normalize(),
    up = front.clone().cross(right).normalize()
  return CAMERA_PRESETS.map((p) => ({
    ...p,
    dir: front
      .clone()
      .multiplyScalar(p.dir[2])
      .addScaledVector(right, p.dir[0])
      .addScaledVector(up, p.dir[1])
      .normalize()
      .toArray() as Vec,
  }))
}

/**
 * 把「场景适配角度」（yaw 水平转角 / pitch 俯仰角，单位度）换算成相机方向向量。
 * 与 views() 用同一套正面/上方基，yaw=0、pitch=0 即正对模型正面；yaw 正数偏向模型右侧，
 * pitch 正数俯视、负数略仰视。返回的 dir 可直接交给 viewer.move() / setCameraPreset()。
 */
export function sceneAngleDir(frame: Frame, yawDeg: number, pitchDeg: number): Vec {
  const front = new Vector3(...frame.front).normalize(),
    right = new Vector3(...frame.up).cross(front).normalize(),
    up = front.clone().cross(right).normalize(),
    yaw = (yawDeg * Math.PI) / 180,
    pitch = (pitchDeg * Math.PI) / 180,
    cosPitch = Math.cos(pitch)
  const dir = front
    .clone()
    .multiplyScalar(cosPitch * Math.cos(yaw))
    .addScaledVector(right, cosPitch * Math.sin(yaw))
    .addScaledVector(up, Math.sin(pitch))
  return dir.normalize().toArray() as Vec
}
export function setBasis(frame: Frame, dir: Vec, which: 'front' | 'bottom') {
  const a = new Vector3(...dir).normalize().multiplyScalar(which === 'front' ? 1 : -1),
    b = new Vector3(...(which === 'front' ? frame.up : frame.front))
  if (Math.abs(a.dot(b)) > 0.995) b.set(0, Math.abs(a.y) > 0.9 ? 0 : 1, Math.abs(a.y) > 0.9 ? 1 : 0)
  b.addScaledVector(a, -a.dot(b)).normalize()
  return {
    front: (which === 'front' ? a : b).toArray() as Vec,
    up: (which === 'front' ? b : a).toArray() as Vec,
  }
}
export function materialText(parts: PartInfo[], frame: Frame, selected: Selection[], dominant?: string) {
  const rows = new Map<string, number>()
  const focus = new Set(selected.map((s) => s.partId))
  const visible = parts
    .filter((p) => !frame.hidden.includes(p.id))
    .sort((a, b) => Number(focus.has(b.id)) - Number(focus.has(a.id)))
  for (const p of visible) {
    const f = surface(p, frame.paint)
    const line = `${p.name} ${f.color.toUpperCase()} ${f.label}（${f.desc}，粗糙度 ${f.roughness.toFixed(2)}，金属度 ${f.metalness.toFixed(2)}${f.texture ? '，使用实拍纹理' : ''}）`
    rows.set(line, (rows.get(line) || 0) + 1)
  }
  const patches = new Set(
    Object.values(frame.paint.details)
      .filter((d) => !frame.hidden.includes(d.target.partId))
      .map((d) => `${parts.find((p) => p.id === d.target.partId)?.name} 局部 ${d.color}`),
  )
  return (
    [
      dominant ? `可见主色 ${dominant}` : '',
      ...[...rows].slice(0, 32).map(([label, n]) => label + (n > 1 ? ` ×${n}` : '')),
      ...[...patches].slice(0, 14),
    ]
      .filter(Boolean)
      .join('；') || '按 CAD 原色'
  )
}
export const swatches: Record<string, string> = {
  黑: '#20242b',
  白: '#f9fafb',
  灰: '#838d97',
  银: '#bfc7d0',
  红: '#d53635',
  蓝: '#245ac2',
  绿: '#358b66',
  金: '#d0a455',
  黄: '#f5c132',
  橙: '#eb7434',
  紫: '#814bd8',
  粉: '#ef98ad',
  香槟金: '#ddba8d',
  深灰: '#404650',
  浅灰: '#c9ced6',
  深蓝: '#1c3966',
  青: '#0b9993',
}
/** A deterministic local command grammar. Unrecognized targets never expand to all parts. */
export function interpret(text: string, parts: PartInfo[], selection: Selection[]) {
  const match = (
    [
      [/螺丝|螺栓|螺钉|bolt|screw/i, /bolt|screw|螺丝|螺栓|螺钉/i],
      [/螺母|nut/i, /螺母|nut/i],
      [/支架|bracket/i, /bracket|支架/i],
      [/底板|面板|plate/i, /plate|面板|底板/i],
      [/轴|rod/i, /轴|rod|shaft/i],
      [/外壳|壳体/i, /外壳|壳体|case|housing/i],
    ] as const
  ).find(([r]) => r.test(text))
  // Consume the longest names first. A separately mentioned shorter name still counts.
  const normalize = (p: PartInfo) => p.name.trim().toLowerCase()
  let rest = text.toLowerCase().replace(/#[\da-f]{6}/g, ' ')
  const candidates = new Set(parts.map(normalize).filter((name) => name && rest.includes(name)))
  const names = new Set<string>()
  for (const name of [...candidates].sort((a, b) => b.length - a.length)) {
    if (!rest.includes(name)) continue
    names.add(name)
    rest = rest.replaceAll(name, ' ')
  }
  const named = parts.filter((p) => names.has(normalize(p)))
  const targets = /选中|所选/.test(text)
    ? selection
    : (named.length
        ? named
        : match
          ? parts.filter((p) => match[1].test(p.name))
          : /全模型|全部部件|整机|整个模型/.test(text)
            ? parts
            : []
      ).map(whole)
  const tintText = rest.replace(/黄铜|紫铜|金属/g, '')
  const colorKey = Object.keys(swatches)
    .sort((a, b) => b.length - a.length)
    .find((k) => tintText.includes(k))
  const color = text.match(/#[\da-f]{6}/i)?.[0] || (colorKey ? swatches[colorKey] : undefined)
  const preset =
    [...MATERIAL_PRESETS].sort((a, b) => b.label.length - a.label.length).find((p) => rest.includes(p.label))
      ?.id || (/不锈钢/.test(rest) ? 'brushed-steel' : /塑料/.test(rest) ? 'matte-plastic' : undefined)
  if (!targets.length) throw Error('未找到指定部件，请使用树中的名称或“选中部件”。')
  const visible = /隐藏/.test(text) ? false : /显示/.test(text) ? true : undefined
  if (visible == null && !color && !preset) throw Error('请提供颜色、色值、材质名或显示 / 隐藏操作')
  if (visible == null && preset && !targets.every(full))
    throw Error('材质仅适用于整件，请切换到体选择或从部件树选择整件。点、线、面可以单独改色。')
  return {
    targets,
    patch: {
      ...(color ? { color } : {}),
      ...(preset ? { preset, roughness: undefined, metalness: undefined } : {}),
    },
    visible,
  }
}
// Odd multiplier is a permutation of the 24-bit domain; zero belongs to the background.
export function maskCode(index: number) {
  if (index < 0 || index >= 0xffffff) throw Error('遮罩部件编号超出范围')
  return Math.imul(index + 1, 0x9e3779) & 0xffffff
}
export function maskHex(index: number) {
  return '#' + maskCode(index).toString(16).padStart(6, '0')
}
export function composeModels(models: ParsedModel[], positions: Vec[], explode: number): ParsedModel {
  if (models.length === 1 && !explode && !positions[0]?.some(Boolean)) return models[0]
  const out: ParsedModel = {
    data: { parts: [], faces: [], bboxSize: [0, 0, 0], fileName: models[0].data.fileName, totalTriangles: 0 },
    geometryByPart: new Map(),
  }
  const box = new Box3()
  models.forEach((model, i) => {
    const bounds = new Box3(),
      boxes = new Map<string, Box3>()
    for (const [id, g] of model.geometryByPart) {
      const b = new Box3().setFromBufferAttribute(
        new BufferAttribute(
          g.position.length ? g.position : g.edgePoints.length ? g.edgePoints : g.vertices,
          3,
        ),
      )
      boxes.set(id, b)
      bounds.union(b)
    }
    const center = bounds.getCenter(new Vector3()),
      r = bounds.getSize(new Vector3()).length() * 0.35
    const offset = new Vector3(...(positions[i] ?? [0, 0, 0]))
    const triOffset = out.data.totalTriangles,
      faceOffset = out.data.faces.length
    for (const p of model.data.parts) {
      const g = model.geometryByPart.get(p.id)!,
        id = i ? `${i}/${p.id}` : p.id,
        b = boxes.get(p.id)!
      const delta = b.getCenter(new Vector3()).sub(center)
      if (delta.lengthSq() < 1e-12) delta.set(0, 1, 0)
      delta
        .normalize()
        .multiplyScalar(r * explode)
        .add(offset)
      box.union(b.translate(delta))
      const translate = (src: Float32Array) => {
        if (!delta.lengthSq()) return src
        const dst = src.slice()
        for (let j = 0; j < dst.length; j += 3) {
          dst[j] += delta.x
          dst[j + 1] += delta.y
          dst[j + 2] += delta.z
        }
        return dst
      }
      out.geometryByPart.set(id, {
        ...g,
        position: translate(g.position),
        vertices: translate(g.vertices),
        edgePoints: translate(g.edgePoints),
      })
      out.data.parts.push({
        ...p,
        id,
        meshIndex: out.data.parts.length,
        faceStart: p.faceStart + faceOffset,
        triStart: p.triStart + triOffset,
      })
    }
    for (const f of model.data.faces)
      out.data.faces.push({
        ...f,
        index: f.index + faceOffset,
        partId: i ? `${i}/${f.partId}` : f.partId,
        triStart: f.triStart + triOffset,
      })
    out.data.totalTriangles += model.data.totalTriangles
  })
  out.data.bboxSize = box.getSize(new Vector3()).toArray() as Vec
  return out
}
export function dominantPixel(albedo: Uint8Array, mask: Uint8Array) {
  const counts = new Map<number, number>()
  let peak = 0,
    result = ''
  for (let i = 0; i < mask.length; i += 4) {
    if (!(mask[i] | mask[i + 1] | mask[i + 2])) continue
    const c = albedo[i] * 65536 + albedo[i + 1] * 256 + albedo[i + 2],
      n = 1 + (counts.get(c) || 0)
    counts.set(c, n)
    if (n > peak) {
      peak = n
      result = '#' + c.toString(16).padStart(6, '0')
    }
  }
  return result
}
