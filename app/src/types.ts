export interface PartInfo {
  id: string
  name: string
  kind: PartKind
  edgeCount: number
  meshIndex: number
  faceStart: number
  faceCount: number
  triStart: number
  triCount: number
  color: string
  visible: boolean
  vertexCount: number
}

export interface FaceInfo {
  index: number
  partId: string
  color?: string
  localIndex: number
  triStart: number
  triCount: number
}

export interface ModelData {
  parts: PartInfo[]
  faces: FaceInfo[]
  totalTriangles: number
  bboxSize: [number, number, number]
  fileName: string
}

export interface CameraPreset {
  id: string
  label: string
  dir: [number, number, number]
}

/** 自动取景产出的候选机位（由 framing.ts 打分生成）。 */
export interface CameraCandidate {
  id: string
  label: string
  dir: [number, number, number]
  /** 综合分 0..1 = 0.65 × coverageScore + 0.35 × contourScore */
  score: number
  /** 目标像素占画面比例 0..1 */
  coverage: number
}

/** 相机当前姿态，供条件包 metadata 记录。 */
export interface CameraState {
  position: [number, number, number]
  target: [number, number, number]
  projection?: 'perspective' | 'orthographic'
  zoom?: number
  height?: number
  up?: [number,number,number]
  fov: number
  near: number
  far: number
}

export const CAMERA_PRESETS: CameraPreset[] = [
  { id: 'hero', label: '45° 主视', dir: [1, 0.62, 1] },
  { id: 'front', label: '前视', dir: [0, 0, 1] },
  { id: 'back', label: '后视', dir: [0, 0, -1] },
  { id: 'left', label: '左视', dir: [-1, 0, 0] },
  { id: 'right', label: '右视', dir: [1, 0, 0] },
  { id: 'top', label: '顶视', dir: [0, 1, 0.001] },
]

/**
 * 几何连通面簇：把「视觉上是一个面」的多个 B-rep 面合并成一个可选择单元。
 *
 * 为什么需要单独的概念而不是塞进 FaceInfo：FaceInfo 表达的是 STEP 的 B-rep 面
 * （有 triStart/triCount、可单独改色），面簇是"选择层"的聚合，两者语义不同。
 * 一个 cluster 含 N 个 B-rep 面，改色/高亮按簇走，底层数据仍按面存。
 */
export interface FaceCluster {
  id: string
  partId: string
  /** 簇内所有 B-rep 面的全局 faceIndex */
  faceIndices: number[]
  /** 簇内三角形总数（用于面板展示与高亮规模保护） */
  triCount: number
  /** 簇的平均法线（已归一化），供调试与后续做朝向判断 */
  normal: [number, number, number]
}

/** Each leaf is one OCCT solid or non-solid shape in one assembly occurrence. */
export type PartKind = 'solid' | 'surface' | 'wire' | 'vertex'
/** Toolbar order also defines the keyboard shortcuts (1–4). */
export const PICK_MODES = ['vertex', 'edge', 'face', 'solid'] as const
export type PickMode = typeof PICK_MODES[number]
export type Selection =
  | { kind: 'vertex' | 'edge'; partId: string; index: number }
  | { kind: 'face'; partId: string; faceIndex: number; faceIndices: number[] }
  | { kind: 'solid' | 'part'; partId: string }

export const MODE_LABEL: Record<PickMode, string> = { vertex: '点', edge: '线', face: '面', solid: '体' }
export const PART_LABEL: Record<PartKind, string> = { solid: '实体', surface: '曲面', wire: '线框', vertex: '孤立点' }

export type ChannelId = 'beauty' | 'depth' | 'normal' | 'mask' | 'albedo' | 'edge'

export const CHANNEL_META: Record<ChannelId, { label: string; hint: string }> = {
  beauty: { label: 'Beauty', hint: 'PBR 着色成品参考' },
  depth: { label: 'Depth', hint: '线性深度 8bit · 近白远黑' },
  normal: { label: 'Normal', hint: '视空间法线' },
  mask: { label: 'PartMask', hint: '系统内部部件编号色图；不是图像编辑 API 遮罩' },
  albedo: { label: 'Albedo', hint: '纯反照率无光照' },
  edge: { label: 'Edge', hint: '曲率与轮廓线' },
}

export interface MaterialPreset {
  id: string
  label: string
  /** 分组，用于右栏分栏展示 */
  group: string
  /** 一句话说明，用于生成提示词的材质描述 */
  desc: string
  roughness: number
  metalness: number
  clearcoat: number
  clearcoatRoughness: number
}

export const MATERIAL_GROUPS = ['塑料与涂层', '金属', '软质', '其他'] as const

/**
 * 工业产品常见的表面处理，按组排列。
 */
export const MATERIAL_PRESETS: MaterialPreset[] = [
  // ---------- 塑料与涂层 ----------
  { id: 'matte-plastic', label: '哑光塑料', group: '塑料与涂层', desc: '哑光 ABS 塑料，表面细磨砂', roughness: 0.85, metalness: 0.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'semi-matte-plastic', label: '半哑光塑料', group: '塑料与涂层', desc: '半哑光注塑塑料，柔和反光', roughness: 0.55, metalness: 0.0, clearcoat: 0.15, clearcoatRoughness: 0.6 },
  { id: 'gloss-plastic', label: '亮面塑料', group: '塑料与涂层', desc: '亮面注塑塑料，高光紧致', roughness: 0.16, metalness: 0.0, clearcoat: 0.6, clearcoatRoughness: 0.12 },
  { id: 'acrylic-gloss', label: '高光亚克力', group: '塑料与涂层', desc: '高光亚克力，通透的镜面反光', roughness: 0.07, metalness: 0.0, clearcoat: 0.9, clearcoatRoughness: 0.05 },
  { id: 'acrylic-frosted', label: '磨砂亚克力', group: '塑料与涂层', desc: '磨砂亚克力，漫透光', roughness: 0.62, metalness: 0.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'soft-touch', label: '软触漆', group: '塑料与涂层', desc: '软触感涂层，细腻哑光', roughness: 0.78, metalness: 0.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'powder-coat', label: '粉末喷涂', group: '塑料与涂层', desc: '粉末喷涂，均匀砂面', roughness: 0.65, metalness: 0.15, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'metallic-paint', label: '金属漆', group: '塑料与涂层', desc: '金属漆，带清漆层与金属颗粒', roughness: 0.35, metalness: 0.55, clearcoat: 0.4, clearcoatRoughness: 0.25 },
  { id: 'pearlescent', label: '珠光漆', group: '塑料与涂层', desc: '珠光漆，随角度变色', roughness: 0.24, metalness: 0.35, clearcoat: 0.75, clearcoatRoughness: 0.1 },
  { id: 'piano-black', label: '钢琴黑', group: '塑料与涂层', desc: '钢琴烤漆，深黑高光泽', roughness: 0.1, metalness: 0.0, clearcoat: 1.0, clearcoatRoughness: 0.03 },

  // ---------- 金属 ----------
  { id: 'brushed-alu', label: '拉丝铝', group: '金属', desc: '拉丝铝，细直纹路', roughness: 0.42, metalness: 1.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'polished-alu', label: '镜面铝', group: '金属', desc: '镜面抛光铝，锐利反射', roughness: 0.06, metalness: 1.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'bead-blasted', label: '喷砂铝', group: '金属', desc: '喷砂处理铝，均匀哑光', roughness: 0.68, metalness: 1.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'anodized', label: '阳极氧化', group: '金属', desc: '阳极氧化铝，缎面柔光', roughness: 0.52, metalness: 0.85, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'chrome', label: '镀铬', group: '金属', desc: '镀铬镜面，冷白高反射', roughness: 0.03, metalness: 1.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'brushed-steel', label: '拉丝不锈钢', group: '金属', desc: '拉丝不锈钢，冷灰细纹', roughness: 0.34, metalness: 1.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'brass', label: '黄铜', group: '金属', desc: '黄铜，暖金色金属光泽', roughness: 0.28, metalness: 1.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'copper', label: '紫铜', group: '金属', desc: '紫铜，红金色金属光泽', roughness: 0.3, metalness: 1.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'cast-iron', label: '铸铁', group: '金属', desc: '铸铁，粗糙颗粒表面', roughness: 0.78, metalness: 0.9, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'galvanized', label: '镀锌板', group: '金属', desc: '镀锌钢板，结晶锌花', roughness: 0.58, metalness: 0.95, clearcoat: 0.0, clearcoatRoughness: 1.0 },

  // ---------- 软质 ----------
  { id: 'rubber', label: '橡胶', group: '软质', desc: '哑光橡胶，深色漫反射', roughness: 0.95, metalness: 0.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'silicone', label: '硅胶', group: '软质', desc: '食品级硅胶，柔哑表面', roughness: 0.88, metalness: 0.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },
  { id: 'leather', label: '皮革', group: '软质', desc: '皮革，细腻纹理与柔和光泽', roughness: 0.72, metalness: 0.0, clearcoat: 0.2, clearcoatRoughness: 0.5 },
  { id: 'canvas', label: '帆布', group: '软质', desc: '帆布织物，粗糙编织纹理', roughness: 0.92, metalness: 0.0, clearcoat: 0.0, clearcoatRoughness: 1.0 },

  // ---------- 其他 ----------
  { id: 'ceramic', label: '陶瓷', group: '其他', desc: '釉面陶瓷，柔和高光', roughness: 0.12, metalness: 0.0, clearcoat: 0.85, clearcoatRoughness: 0.08 },
  { id: 'bone-china', label: '骨瓷', group: '其他', desc: '骨瓷，细腻通透的釉面', roughness: 0.08, metalness: 0.0, clearcoat: 0.95, clearcoatRoughness: 0.04 },
  { id: 'glass', label: '玻璃', group: '其他', desc: '透明玻璃，锐利折射', roughness: 0.03, metalness: 0.0, clearcoat: 1.0, clearcoatRoughness: 0.02 },
  { id: 'frosted-glass', label: '磨砂玻璃', group: '其他', desc: '磨砂玻璃，漫透光', roughness: 0.46, metalness: 0.0, clearcoat: 0.4, clearcoatRoughness: 0.5 },
  { id: 'wood', label: '木纹', group: '其他', desc: '实木，哑光木纹', roughness: 0.7, metalness: 0.0, clearcoat: 0.15, clearcoatRoughness: 0.6 },
  { id: 'marble', label: '大理石', group: '其他', desc: '抛光大理石，微弱反射', roughness: 0.18, metalness: 0.0, clearcoat: 0.6, clearcoatRoughness: 0.15 },
]

const PRESET_BY_ID = new Map(MATERIAL_PRESETS.map((p) => [p.id, p]))

export function presetById(id: string): MaterialPreset | null {
  return PRESET_BY_ID.get(id) ?? null
}

/**
 * 按 occt 给的颜色粗判一个起始材质：深灰无彩 → 金属，高饱和 → 塑料，
 * 浅灰无彩 → 阳极氧化（电子产品最典型的外壳）。
 * 只是起点，用户随时可以改。
 */
export function guessPresetByColor(hex: string): MaterialPreset {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return PRESET_BY_ID.get('matte-plastic')!
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const sat = max === 0 ? 0 : (max - min) / max
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  const spread = max - min

  if (spread <= 22) {
    if (lum >= 0.82) return PRESET_BY_ID.get('brushed-alu')!
    if (lum >= 0.5) return PRESET_BY_ID.get('anodized')!
    if (lum >= 0.22) return PRESET_BY_ID.get('brushed-steel')!
    return PRESET_BY_ID.get('matte-plastic')!
  }
  if (sat > 0.45) return PRESET_BY_ID.get('gloss-plastic')!
  if (sat > 0.22) return PRESET_BY_ID.get('semi-matte-plastic')!
  return PRESET_BY_ID.get('matte-plastic')!
}
