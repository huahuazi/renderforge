/**
 * 生图端点配置与调用层
 *
 * 设计约束（硬性）：
 * 1. apiKey 只存在 localStorage 与本进程内存，绝不写进 URL、日志或错误信息；
 *    UI 上只显示掩码，任何对外文本都先过 redact()。
 * 2. 所有网络请求都是 fetch + AbortController 超时，不依赖调用方兜底。
 * 3. 能力探测失败返回 'UNKNOWN'，绝不允许降级硬走。
 *
 * 能力等级（按控制力从强到弱，见产品分级表）：
 *   L1 = 支持 extra_body 传 depth/normal 等结构化条件（控制力最强）
 *   L2 = 走 chat/completions 多图输入（提示词 + beauty/depth/normal）
 *   L3 = depth/normal/albedo 拼成横向三联图，走 images/edits 单图
 *   L4 = images/edits 使用单张 beauty 外观参考图（最弱但可用）
 *   UNKNOWN = 探测失败
 *
 * 关于 L1 的工程决定：**L1 不做自动探测**。L1 依赖往请求体里塞非标准字段
 * （extra_body.controlnet / depth 等），而各网关对未知字段的处理差异极大
 * ——有的静默丢弃并仍返回 200，有的直接 400 甚至 422，同一份探测请求在不同
 * 网关上会得到互相矛盾的结论，无法可靠判定「到底吃不吃结构化条件」。
 * 因此 L1 只作为文档概念保留（所以不在 Capability 联合类型里，避免出现
 * 「类型上有、代码里没路径」的半成品状态）；将来一旦锁定目标网关并确认其
 * 对 extra_body 的契约，再补一条独立探测与生成路径。
 */

export type Capability = 'L2' | 'L3' | 'L4' | 'UNKNOWN'
export type RenderStyle = 'white-background' | 'scene'

/* ------------------------------------------------------------------ *
 * 输出清晰度
 * ------------------------------------------------------------------ */

export type ResolutionId = 'draft' | 'standard' | 'high' | 'ultra'

export interface ResolutionOption {
  id: ResolutionId
  label: string
  /** 一句话规格，展示在卡片副标题 */
  note: string
  /** 请求 images/edits 的 size 参数 */
  size: string
  /** 参考通道图的渲染边长（同时决定三联图高度） */
  captureSize: number
  /** 写进提示词的清晰度描述 */
  promptHint: string
}

/**
 * 四档清晰度。刻意把 size 与 captureSize 分开：
 * - size 是「告诉网关要多大」——很多兼容网关只吃 1024x1024，写别的直接 400；
 * - captureSize 是「我们自己渲染参考通道多大」——完全可控，直接决定几何参考精度。
 *
 * 所以即使网关拒绝了目标尺寸（callImagesEdits 会自动降级重试并在结果里标注），
 * 参考图采样精度这一半仍然按用户所选档位生效，不是假装有效。
 */
export const RESOLUTIONS: ResolutionOption[] = [
  {
    id: 'draft',
    label: '草稿',
    note: '1024 · 快速预览',
    size: '1024x1024',
    captureSize: 1024,
    promptHint: '快速预览级输出，1024×1024，优先保持主体结构、比例和配色',
  },
  {
    id: 'standard',
    label: '标准',
    note: '1024 · 常规交付',
    size: '1024x1024',
    captureSize: 1536,
    promptHint: '标准商业交付级输出，1024×1024，结构完整、细节清晰',
  },
  {
    id: 'high',
    label: '高清',
    note: '1536 · 精修',
    size: '1536x1536',
    captureSize: 2048,
    promptHint: '高分辨率精修输出，1536×1536，轮廓与参考图已有的材质细节清楚自然',
  },
  {
    id: 'ultra',
    label: '超清',
    note: '2048 · 最高',
    size: '2048x2048',
    captureSize: 2048,
    promptHint: '最高分辨率输出，2048×2048，清晰呈现参考图已有的边缘与表面细节，不新增纹理或结构',
  },
]

export const DEFAULT_RESOLUTION_ID: ResolutionId = 'standard'

export function resolutionById(id: ResolutionId | null | undefined): ResolutionOption {
  return RESOLUTIONS.find((r) => r.id === id) ?? RESOLUTIONS[1]
}

/* ------------------------------------------------------------------ *
 * 场景预设
 * ------------------------------------------------------------------ */

/** 场景适配机位：相对模型正面/水平面的偏航与俯仰角（度），由 3D 视口按它渲染参考图。 */
export interface SceneAngle {
  id: string
  label: string
  /** 水平转角（度）：0 为模型正面，正数偏向模型右侧 */
  yaw: number
  /** 俯仰角（度）：正数俯视、0 平视、负数略仰视 */
  pitch: number
}

/** 预设未单独配置角度时的兜底机位组（主视 / 侧前 / 高位俯拍）。 */
export const DEFAULT_SCENE_ANGLES: SceneAngle[] = [
  { id: 'hero', label: '场景主视', yaw: 18, pitch: 18 },
  { id: 'side', label: '侧前 40°', yaw: -38, pitch: 16 },
  { id: 'high', label: '高位俯拍', yaw: 12, pitch: 42 },
]

export interface ScenePreset {
  id: string
  label: string
  /** 卡片上的一句话说明 */
  hint: string
  /** 直接写进提示词的环境 / 背景 / 光照描述，必须是可执行的具体描述 */
  description: string
  /** 该场景自动适配的机位组；缺省用 DEFAULT_SCENE_ANGLES */
  angles?: SceneAngle[]
}

/**
 * 白底预设：只覆盖「背景与光影」，不改固定骨架里的影棚主光逻辑。
 * 用户选中的 description 会作为补充句拼进白底提示词末尾。
 */
export const WHITE_BACKGROUND_PRESETS: ScenePreset[] = [
  {
    id: 'white-clean',
    label: '标准白底',
    hint: '纯白无缝 · 棚拍柔光',
    // 骨架提示词里已经写了「纯白无缝背景 + 柔光箱 + 接触阴影」，
    // 这条只补「均匀度」这一个维度，避免同一句话在提示词里出现两遍。
    description:
      '纯白无缝背景，使用均匀柔和的影棚光，主体下方保留轻微、自然的接触阴影；背景干净，不做明显渐变或光晕',
  },
  {
    id: 'white-shadow',
    label: '柔和投影',
    hint: '白底 + 渐变接触阴影',
    description:
      '纯白无缝背景，主体下方有柔和、方向与主光一致的接触阴影，地面只保留极淡且可信的反射；阴影自然衰减，不出现悬浮感',
  },
  {
    id: 'white-floating',
    label: '无影漂浮',
    hint: '电商主图 · 无阴影',
    description:
      '纯白无缝背景，产品以干净的悬浮陈列方式呈现，不显示地面、支架或投影；边缘自然清晰，不添加光晕，整体仍像真实电商产品摄影',
  },
  {
    id: 'white-gradient',
    label: '浅灰渐变',
    hint: '浅灰到白 · 更显高级',
    description:
      '背景为由浅灰自然过渡到白色的影棚渐变，主体下方只有与光源方向一致的极淡接触阴影；渐变均匀克制，不做暗角或戏剧化压边',
  },
]

/**
 * 场景预设：按真实使用场景分组，每条都写到「产品摆在什么面上、光从哪来、
 * 背景怎么虚化、机位大概什么角度」——只写「温馨客厅」四个字对图像模型几乎等于没说。
 *
 * 关于机位：场景图不锁 CAD 视口角度，所以每条预设自带一个自然的拍摄角度。
 * 形体仍然由提示词里的几何约束锁死，改的只是「从哪儿看」。
 */
export const SCENE_PRESETS: ScenePreset[] = [
  {
    id: 'living-room',
    label: '家居客厅',
    hint: '北欧 · 落地窗自然光',
    description:
      '真实北欧风格客厅，浅橡木矮几与米白墙面，产品按真实尺寸稳妥放在桌面上；右侧窗户提供柔和日光，' +
      '背景家具和少量绿植自然虚化，机位接近产品中部高度，产品与桌面有可信接触阴影，曝光和白平衡自然',
    angles: [
      { id: 'eye', label: '沙发平视', yaw: 22, pitch: 9 },
      { id: 'side', label: '侧前 36°', yaw: -36, pitch: 15 },
      { id: 'high', label: '轻俯主视', yaw: 10, pitch: 28 },
    ],
  },
  {
    id: 'workshop',
    label: '工业车间',
    hint: '金属台面 · 冷白顶光',
    description:
      '整洁的现代工业车间，产品稳妥放在干净的金属工作台上，背景机床与钢架保持真实尺度并适度虚化；' +
      '冷白顶灯与侧面环境光形成自然、方向一致的照明，略俯视以呈现台面纵深，不添加飞散粉尘或无关零件',
    angles: [
      { id: 'hero', label: '斜俯主视', yaw: 24, pitch: 24 },
      { id: 'side', label: '侧前 45°', yaw: -42, pitch: 18 },
      { id: 'high', label: '高位俯拍', yaw: 12, pitch: 44 },
    ],
  },
  {
    id: 'outdoor',
    label: '户外自然',
    hint: '自然侧光 · 户外实景',
    description:
      '真实户外自然环境，产品稳放在平整岩面上，周围植被与远处地形仅作克制背景；柔和的清晨或傍晚自然光从侧后方照来，' +
      '保留可信接触阴影和自然色彩，机位接近产品高度，避免夸张逆光、过强轮廓光与不合理的广角透视',
    angles: [
      { id: 'hero', label: '低机位平视', yaw: 20, pitch: 3 },
      { id: 'side', label: '侧前 40°', yaw: -38, pitch: 10 },
      { id: 'high', label: '轻俯主视', yaw: 10, pitch: 26 },
    ],
  },
  {
    id: 'desk',
    label: '办公桌面',
    hint: '浅灰桌面 · 窗光',
    description:
      '真实、整洁的办公桌面，产品自然放在浅灰桌面上，尺寸与桌面物件比例可信；笔记本和杯子等少量办公物件放在远处并轻微虚化，' +
      '左侧窗光柔和照入，机位轻微俯视，产品整体清晰，桌面接触关系和阴影自然',
    angles: [
      { id: 'hero', label: '斜俯主视', yaw: 18, pitch: 27 },
      { id: 'side', label: '侧前 45°', yaw: -38, pitch: 22 },
      { id: 'high', label: '高位俯拍', yaw: 10, pitch: 46 },
    ],
  },
  {
    id: 'expo',
    label: '展会展台',
    hint: '深色展台 · 柔和重点灯',
    description:
      '真实的工业产品展会展台，产品稳妥陈列在深色哑光展示台上；顶部展厅灯与一盏柔和重点灯共同照明，' +
      '背景展台和观众只作低对比度虚化背景，地面保持干燥，机位平视略低，避免强烈光斑和镜面反射',
    angles: [
      { id: 'hero', label: '展台平视', yaw: 16, pitch: 5 },
      { id: 'side', label: '侧前 38°', yaw: -36, pitch: 12 },
      { id: 'high', label: '轻俯主视', yaw: 10, pitch: 26 },
    ],
  },
  {
    id: 'clean-room',
    label: '洁净医疗',
    hint: '纯白实验室 · 无影灯',
    description:
      '真实洁净实验室，产品放在白色工作台上，背景器械与柜体简洁且适度虚化；均匀的柔和顶光配合环境补光，' +
      '保持水平的平视机位、自然冷白平衡和可信接触阴影，不让背景高光过曝',
    angles: [
      { id: 'hero', label: '水平主视', yaw: 15, pitch: 8 },
      { id: 'side', label: '侧前 35°', yaw: -34, pitch: 13 },
      { id: 'high', label: '轻俯主视', yaw: 8, pitch: 28 },
    ],
  },
  {
    id: 'dark-hero',
    label: '暗调主视觉',
    hint: '深灰布景 · 柔和轮廓光',
    description:
      '暗调产品摄影棚，哑光深灰背景与深色展示台构成真实布景；一盏柔和主光配合弱轮廓补光，' +
      '准确呈现产品表面而不过曝，机位略低、产品完整入画，保留暗部细节和自然阴影，不做海报文字或夸张光效',
    angles: [
      { id: 'hero', label: '低机位微仰', yaw: 18, pitch: -3 },
      { id: 'side', label: '侧前 40°', yaw: -38, pitch: 8 },
      { id: 'high', label: '主视轻俯', yaw: 10, pitch: 22 },
    ],
  },
  {
    id: 'magazine',
    label: '杂志封面',
    hint: '实体几何展板 · 柔和定向光',
    description:
      '暖橙与米白哑光展板组成的实体摄影布景，产品置于前景展示台上，材料与接触关系真实；柔和定向主光形成清楚但自然的阴影，' +
      '正面略偏侧的平视机位，产品清晰完整，不叠加杂志文字、边框或平面图形',
    angles: [
      { id: 'hero', label: '正面偏侧', yaw: 12, pitch: 7 },
      { id: 'side', label: '侧前 35°', yaw: -34, pitch: 14 },
      { id: 'high', label: '轻俯主视', yaw: 8, pitch: 26 },
    ],
  },
  {
    id: 'concrete',
    label: '极简水泥',
    hint: '清水混凝土 · 冷调',
    description:
      '清水混凝土台面与墙面构成的简洁室内实景，产品自然放在台面上；左侧柔和自然光表现混凝土细微纹理，' +
      '轻微俯视，保持台面、墙面和产品比例可信，阴影自然、色调克制',
    angles: [
      { id: 'hero', label: '斜俯主视', yaw: 20, pitch: 20 },
      { id: 'side', label: '侧前 40°', yaw: -36, pitch: 16 },
      { id: 'high', label: '高位俯拍', yaw: 10, pitch: 38 },
    ],
  },
  {
    id: 'blueprint',
    label: '工程蓝图',
    hint: '深蓝图纸背景 · 写实产品',
    description:
      '工程展示摄影布景：深蓝色实体背景板上有低对比度的印刷网格与图纸，产品放在前方实体台面上并保持写实外观；' +
      '机位平稳、照明均匀，图纸只留在背景，不覆盖产品，不添加可读尺寸、文字或 CAD 线框',
    angles: [
      { id: 'hero', label: '正面平视', yaw: 14, pitch: 7 },
      { id: 'side', label: '侧前 35°', yaw: -32, pitch: 13 },
      { id: 'high', label: '轻俯主视', yaw: 8, pitch: 26 },
    ],
  },
]

export interface EndpointConfig {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
}

export const ENDPOINT_STORAGE_KEY = 'renderforge.endpoint'

export const DEFAULT_ENDPOINT: EndpointConfig = {
  baseUrl: '',
  apiKey: '',
  model: '',
  timeoutMs: 60000,
}

export const DEFAULT_TEST_TIMEOUT_MS = 10000

/**
 * 统一的端点错误：message 已脱敏，可安全展示给用户。
 *
 * `attempts` 是可选字段，只在 probeCapability 的鉴权失败上填 —— 用户排查
 * 「为什么探测不过」时，需要看到是哪一次请求挂的（/v1/images/edits 400 还是
 * 401）。其它抛出点（request / readErrorBody / 生图失败）保持 undefined，
 * 调用方不用改就兼容。note 与 message 一样，进这个数组前已经过 redact()。
 */
export class EndpointError extends Error {
  status: number | null
  attempts?: ProbeAttempt[]

  constructor(message: string, status: number | null = null, attempts?: ProbeAttempt[]) {
    super(message)
    this.name = 'EndpointError'
    this.status = status
    if (attempts) this.attempts = attempts
  }
}

/* ------------------------------------------------------------------ *
 * 配置读写
 * ------------------------------------------------------------------ */

export function loadEndpoint(): EndpointConfig {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_ENDPOINT }
  try {
    const raw = localStorage.getItem(ENDPOINT_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_ENDPOINT }
    const parsed = JSON.parse(raw) as Partial<EndpointConfig>
    return normalizeEndpoint(parsed)
  } catch {
    return { ...DEFAULT_ENDPOINT }
  }
}

/**
 * 能力探测结果缓存。连通性每次会话仍需验证，但同一端点、模型与凭据的近期探测
 * 结果可以复用，避免反复调用可能计费的图像接口。缓存最多保留 30 天。
 * API Key 只参与内存中的 SHA-256 指纹计算，不会写入能力缓存；旧版未区分凭据的
 * v1 缓存不迁移，避免误用其他账号的能力结论。
 */
const CAPABILITY_CACHE_KEY = 'renderforge.capability.v2'
export const CAPABILITY_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000

async function endpointFingerprint(cfg: EndpointConfig): Promise<string | null> {
  const cryptoApi = globalThis.crypto
  if (!cryptoApi?.subtle || typeof TextEncoder === 'undefined') return null
  const normalizedBaseUrl = (cfg.baseUrl || '').trim().replace(/\/+$/, '')
  const model = (cfg.model || '').trim()
  const apiKey = (cfg.apiKey || '').trim()
  if (!normalizedBaseUrl || !model || !apiKey) return null
  const data = new TextEncoder().encode(JSON.stringify([normalizedBaseUrl, model, apiKey]))
  const digest = await cryptoApi.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface CachedCapability {
  level: Exclude<Capability, 'UNKNOWN'>
  checkedAt: number
}

export async function loadCachedCapabilityInfo(cfg: EndpointConfig): Promise<CachedCapability | null> {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(CAPABILITY_CACHE_KEY)
    if (!raw) return null
    const obj = JSON.parse(raw) as { level?: string; fp?: string; at?: number }
    const fingerprint = await endpointFingerprint(cfg)
    if (!fingerprint || obj.fp !== fingerprint) return null
    if (obj.level !== 'L2' && obj.level !== 'L3' && obj.level !== 'L4') return null
    const checkedAt = Number(obj.at)
    const age = Date.now() - checkedAt
    if (!Number.isFinite(checkedAt) || checkedAt <= 0 || age < 0 || age > CAPABILITY_CACHE_TTL_MS) {
      localStorage.removeItem(CAPABILITY_CACHE_KEY)
      return null
    }
    return { level: obj.level, checkedAt }
  } catch {
    return null
  }
}

export async function loadCachedCapability(cfg: EndpointConfig): Promise<Capability | null> {
  return (await loadCachedCapabilityInfo(cfg))?.level ?? null
}

export async function saveCachedCapability(
  cfg: EndpointConfig,
  level: Capability,
): Promise<CachedCapability | null> {
  if (typeof localStorage === 'undefined' || level === 'UNKNOWN') return null
  try {
    const fingerprint = await endpointFingerprint(cfg)
    if (!fingerprint) return null
    const checkedAt = Date.now()
    localStorage.setItem(CAPABILITY_CACHE_KEY, JSON.stringify({ level, fp: fingerprint, at: checkedAt }))
    return { level, checkedAt }
  } catch {
    /* 存储配额或 Web Crypto 不可用时，静默降级，不影响当前会话 */
    return null
  }
}

export function clearCachedCapability(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(CAPABILITY_CACHE_KEY)
  } catch {
    /* ignore */
  }
}

export function saveEndpoint(cfg: EndpointConfig): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(ENDPOINT_STORAGE_KEY, JSON.stringify(normalizeEndpoint(cfg)))
  } catch {
    // 隐私模式下可能写不进去，静默降级到内存态即可
  }
}

export function normalizeEndpoint(input: Partial<EndpointConfig>): EndpointConfig {
  const timeout = Number(input.timeoutMs)
  return {
    baseUrl: typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '',
    apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
    model: typeof input.model === 'string' ? input.model.trim() : '',
    timeoutMs:
      Number.isFinite(timeout) && timeout >= 1000
        ? Math.min(Math.round(timeout), 600000)
        : DEFAULT_ENDPOINT.timeoutMs,
  }
}

/** 端点是否可用（URL、key、模型都要有）。 */
export function isEndpointReady(cfg: EndpointConfig): { ok: boolean; missing: string[] } {
  const missing: string[] = []
  if (!cfg.baseUrl.trim()) missing.push('Base URL')
  if (!cfg.apiKey.trim()) missing.push('API Key')
  if (!cfg.model.trim()) missing.push('模型名')
  return { ok: missing.length === 0, missing }
}

/**
 * apiKey 掩码。短 key（≤8 位）一律只露 `••••`，
 * 因为「露末 2 位」在 8 位以内的 key 上等于泄漏了 1/4。
 */
export function maskApiKey(key: string): string {
  const k = (key || '').trim()
  if (!k) return '未设置'
  if (k.length <= 8) return '••••'
  const head = k.startsWith('sk-') ? 'sk-' : k.slice(0, 3)
  return `${head}••••${k.slice(-4)}`
}

/** 把 apiKey 从任意文本里抹掉，防止泄漏到错误信息/日志。 */
export function redact(text: string, apiKey: string): string {
  let out = text
  const key = (apiKey || '').trim()
  if (key.length >= 4) out = out.split(key).join('••••')
  return out
}

function errorMessageOf(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/* ------------------------------------------------------------------ *
 * URL / 请求基础设施
 * ------------------------------------------------------------------ */

/** baseUrl 允许带或不带 /v1，这里做一次和稀泥拼接。 */
export function apiUrl(baseUrl: string, path: string): string {
  const base = (baseUrl || '').trim().replace(/\/+$/, '')
  const p = path.startsWith('/') ? path : `/${path}`
  if (/\/v1$/i.test(base) && /^\/v1(\/|$)/i.test(p)) return `${base}${p.slice(3)}`
  return `${base}${p}`
}

interface RequestOptions {
  timeoutMs: number
  apiKey: string
}

async function request(url: string, init: RequestInit, opts: RequestOptions): Promise<Response> {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  init.signal?.throwIfAborted()
  init.signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(), Math.max(1000, opts.timeoutMs))
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch (e) {
    init.signal?.throwIfAborted()
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new EndpointError(`请求超时（${opts.timeoutMs}ms），检查网络或把超时调大`)
    }
    throw new EndpointError(`网络请求失败：${redact(errorMessageOf(e), opts.apiKey)}`)
  } finally {
    init.signal?.removeEventListener('abort', cancel)
    clearTimeout(timer)
  }
}

async function readErrorBody(res: Response, apiKey: string): Promise<string> {
  try {
    const text = await res.text()
    const trimmed = text.trim()
    if (!trimmed) return ''
    try {
      const json = JSON.parse(trimmed) as { error?: { message?: string }; message?: string }
      const msg = json.error?.message ?? json.message
      if (typeof msg === 'string' && msg) return redact(msg, apiKey).slice(0, 300)
    } catch {
      // 非 JSON，直接截断原文
    }
    return redact(trimmed, apiKey).slice(0, 300)
  } catch {
    return ''
  }
}

function authHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}` }
}

/* ------------------------------------------------------------------ *
 * 连通性测试
 * ------------------------------------------------------------------ */

export interface ConnectionTestResult {
  ok: boolean
  message: string
  models: string[]
  latencyMs: number
  status: number | null
}

/** GET {baseUrl}/models，10s 超时。 */
export async function testConnection(
  cfg: EndpointConfig,
  timeoutMs = DEFAULT_TEST_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<ConnectionTestResult> {
  const ready = isEndpointReady(cfg)
  if (!cfg.baseUrl.trim() || !cfg.apiKey.trim()) {
    throw new EndpointError(`端点信息不完整，缺少：${ready.missing.join(' / ')}`)
  }

  const url = apiUrl(cfg.baseUrl, '/v1/models')
  const t0 = performance.now()
  const res = await request(
    url,
    { method: 'GET', headers: authHeaders(cfg.apiKey), signal },
    { timeoutMs, apiKey: cfg.apiKey },
  )
  const latencyMs = Math.round(performance.now() - t0)

  if (!res.ok) {
    const body = await readErrorBody(res, cfg.apiKey)
    throw new EndpointError(`连通性测试失败 · HTTP ${res.status}${body ? ` · ${body}` : ''}`, res.status)
  }

  const models: string[] = []
  try {
    const json = (await res.json()) as { data?: Array<{ id?: string }>; models?: Array<{ name?: string }> }
    if (Array.isArray(json.data)) {
      for (const m of json.data) if (typeof m?.id === 'string') models.push(m.id)
    } else if (Array.isArray(json.models)) {
      for (const m of json.models) if (typeof m?.name === 'string') models.push(m.name)
    }
  } catch {
    // 有些网关 /models 返回非标准结构，只要 2xx 就算连通
  }

  return {
    ok: true,
    message: models.length
      ? `连通正常 · ${latencyMs}ms · 可见 ${models.length} 个模型`
      : `连通正常 · ${latencyMs}ms（未返回模型列表）`,
    models,
    latencyMs,
    status: res.status,
  }
}

/* ------------------------------------------------------------------ *
 * 探测素材
 * ------------------------------------------------------------------ */

/** 造一张 256×256 的探针图：白底 + 橙色方块，任何 edits 接口都不会因为纯空图报错。 */
export function makeProbeImage(size = 256, variant: 'beauty' | 'depth' | 'normal' = 'beauty'): string {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new EndpointError('当前浏览器不支持 2D canvas，无法进行能力探测')
  const palette = {
    beauty: { background: '#ffffff', object: '#f1973d', outline: '#222831' },
    depth: { background: '#141414', object: '#b8b8b8', outline: '#eeeeee' },
    normal: { background: '#8080ff', object: '#52bd88', outline: '#344caa' },
  }[variant]
  ctx.fillStyle = palette.background
  ctx.fillRect(0, 0, size, size)
  ctx.fillStyle = palette.object
  ctx.fillRect(size * 0.28, size * 0.28, size * 0.44, size * 0.44)
  ctx.strokeStyle = palette.outline
  ctx.lineWidth = Math.max(2, size * 0.02)
  ctx.strokeRect(size * 0.28, size * 0.28, size * 0.44, size * 0.44)
  return canvas.toDataURL('image/png')
}

function dataUrlToFile(dataUrl: string, name: string): File {
  const comma = dataUrl.indexOf(',')
  const head = comma >= 0 ? dataUrl.slice(0, comma) : ''
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const isBase64 = /;base64/i.test(head)
  const bytes: Uint8Array<ArrayBuffer> = isBase64
    ? base64ToBytes(payload)
    : new TextEncoder().encode(decodeURIComponent(payload))
  const mime = /data:([^;,]+)/i.exec(head)?.[1] ?? 'image/png'
  return new File([bytes], name, { type: mime })
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64)
  const buffer = new ArrayBuffer(binary.length)
  const out = new Uint8Array(buffer)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/* ------------------------------------------------------------------ *
 * 能力探测
 * ------------------------------------------------------------------ */

export interface ProbeAttempt {
  /** 打了哪个接口 */
  path: string
  /** HTTP 状态码，网络错误时为 null */
  status: number | null
  ok: boolean
  note: string
}

export interface ProbeResult {
  level: Capability
  detail: string
  attempts: ProbeAttempt[]
  /**
   * 失败原因分类，给 UI 决定提示话术用（不要靠解析 detail 字符串）。
   * ok = 探测到了等级；network = 请求没到达服务端；capability = 到达了但都不支持。
   */
  reason: 'ok' | 'network' | 'capability'
}

interface ProbeContext {
  signal?: AbortSignal
  cfg: EndpointConfig
  probeImage: string
  attempts: ProbeAttempt[]
}

async function tryEdits(ctx: ProbeContext, withMask: boolean): Promise<boolean> {
  const form = new FormData()
  form.append('model', ctx.cfg.model)
  form.append('prompt', 'keep the orange square, pure white background')
  form.append('image', dataUrlToFile(ctx.probeImage, 'probe.png'))
  if (withMask) form.append('mask', dataUrlToFile(ctx.probeImage, 'probe-mask.png'))
  form.append('n', '1')

  try {
    const res = await request(
      apiUrl(ctx.cfg.baseUrl, '/v1/images/edits'),
      { method: 'POST', headers: authHeaders(ctx.cfg.apiKey), body: form, signal: ctx.signal },
      { timeoutMs: ctx.cfg.timeoutMs, apiKey: ctx.cfg.apiKey },
    )
    if (res.ok) {
      const payload = await res.json().catch(() => null)
      const images = collectImages(payload)
      if (images.length > 0) {
        ctx.attempts.push({
          path: '/v1/images/edits',
          status: res.status,
          ok: true,
          note: withMask ? '接受 image + mask，并返回生成图片' : '接受单图 image，并返回生成图片',
        })
        return true
      }
      ctx.attempts.push({
        path: '/v1/images/edits',
        status: res.status,
        ok: false,
        note: `HTTP ${res.status}，但未返回可识别的生成图片${withMask ? '（含 mask）' : '（仅 image）'}`,
      })
      return false
    }
    const body = await readErrorBody(res, ctx.cfg.apiKey)
    ctx.attempts.push({
      path: '/v1/images/edits',
      status: res.status,
      ok: false,
      note: `HTTP ${res.status}${body ? ` · ${body}` : ''}${withMask ? '（含 mask）' : '（仅 image）'}`,
    })
    return false
  } catch (e) {
    ctx.attempts.push({
      path: '/v1/images/edits',
      status: null,
      ok: false,
      note: redact(errorMessageOf(e), ctx.cfg.apiKey),
    })
    return false
  }
}

async function tryChatWithThreeImages(ctx: ProbeContext): Promise<boolean> {
  const references = [
    { image: ctx.probeImage, label: '产品外观图' },
    { image: makeProbeImage(256, 'depth'), label: '深度图' },
    { image: makeProbeImage(256, 'normal'), label: '法线图' },
  ]
  const body = {
    model: ctx.cfg.model,
    // 探测与正式 L2 请求一致：Beauty、Depth、Normal 三张图。
    modalities: ['image', 'text'],
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `请根据产品外观图保持颜色，根据深度图和法线图保持形体，生成简洁的白底产品测试图并返回图片。参考图顺序：${references.map((r, i) => `${i + 1}=${r.label}`).join('；')}。`,
          },
          ...references.map(({ image }) => ({ type: 'image_url' as const, image_url: { url: image } })),
        ],
      },
    ],
  }

  try {
    const res = await request(
      apiUrl(ctx.cfg.baseUrl, '/v1/chat/completions'),
      {
        method: 'POST',
        signal: ctx.signal,
        headers: { ...authHeaders(ctx.cfg.apiKey), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { timeoutMs: ctx.cfg.timeoutMs, apiKey: ctx.cfg.apiKey },
    )
    if (res.ok) {
      const payload = await res.json().catch(() => null)
      const images = collectImages(payload)
      if (images.length > 0) {
        ctx.attempts.push({
          path: '/v1/chat/completions',
          status: res.status,
          ok: true,
          note: '接受 3 张参考图输入，并返回生成图片',
        })
        return true
      }
      ctx.attempts.push({
        path: '/v1/chat/completions',
        status: res.status,
        ok: false,
        note: `HTTP ${res.status}，但未返回可识别的生成图片`,
      })
      return false
    }
    const detail = await readErrorBody(res, ctx.cfg.apiKey)
    ctx.attempts.push({
      path: '/v1/chat/completions',
      status: res.status,
      ok: false,
      note: `HTTP ${res.status}${detail ? ` · ${detail}` : ''}`,
    })
    return false
  } catch (e) {
    ctx.attempts.push({
      path: '/v1/chat/completions',
      status: null,
      ok: false,
      note: redact(errorMessageOf(e), ctx.cfg.apiKey),
    })
    return false
  }
}

/** 从探测记录里挑出鉴权失败（401/403）：这是 key 的问题，不是能力问题。 */
function findAuthFault(attempts: ProbeAttempt[]): ProbeAttempt | null {
  return attempts.find((a) => a.status === 401 || a.status === 403) ?? null
}

/** 所有请求都死在传输层（DNS/TLS/超时）：此时说「模型不支持图像输入」是误诊。 */
function allNetworkFault(attempts: ProbeAttempt[]): boolean {
  return attempts.length > 0 && attempts.every((a) => a.status === null)
}

/** 找出第一条传输层失败的记录（status === null 表示 fetch 直接 reject）。 */
function findNetworkFault(attempts: ProbeAttempt[]): ProbeAttempt | null {
  return attempts.find((a) => a.status === null) ?? null
}

function throwIfAuthFault(attempts: ProbeAttempt[]): void {
  const fault = findAuthFault(attempts)
  if (fault) {
    // 把已发生的请求记录一起抛出去，UI 才能在失败提示下方折叠展示探测明细
    throw new EndpointError(
      `鉴权失败（HTTP ${fault.status}），请检查 API Key 是否有效`,
      fault.status,
      attempts.map((a) => ({ ...a })),
    )
  }
}

/**
 * 按 L4 → L3 → L2 的顺序探测；全挂返回 UNKNOWN。
 * 401/403 会直接上抛（是 key 的问题，不是能力问题），传输层全军覆没也上抛
 * （是网络问题，不是能力问题），避免把这两类故障都说成「模型不支持图像输入」。
 *
 * 注意：三条路径跑完后必须再统一扫一次 attempts —— 鉴权失败可能出现在
 * 第 2、3 次请求上（例如含 mask 的 edits 返 400、单图 edits 才开始 401），
 * 只在第一次之后检查会把它折叠成 UNKNOWN。
 */
export async function probeCapability(cfg: EndpointConfig, signal?: AbortSignal): Promise<ProbeResult> {
  const ready = isEndpointReady(cfg)
  if (!ready.ok) {
    throw new EndpointError(`端点信息不完整，缺少：${ready.missing.join(' / ')}`)
  }

  const ctx: ProbeContext = {
    cfg,
    signal,
    probeImage: makeProbeImage(),
    attempts: [],
  }

  signal?.throwIfAborted()
  if (await tryEdits(ctx, true)) {
    return {
      level: 'L4',
      detail: 'images/edits 接受 image + 可选 mask，且已返回生成图片：正式出图会使用 Beauty 外观参考图。',
      attempts: ctx.attempts,
      reason: 'ok',
    }
  }

  // 快速失败：省掉后面两次无用请求
  throwIfAuthFault(ctx.attempts)

  signal?.throwIfAborted()
  if (await tryEdits(ctx, false)) {
    return {
      level: 'L3',
      detail: 'images/edits 接受单图并已返回生成图片：将用 depth|normal|albedo 三联图作为编辑输入。',
      attempts: ctx.attempts,
      reason: 'ok',
    }
  }

  signal?.throwIfAborted()
  if (await tryChatWithThreeImages(ctx)) {
    return {
      level: 'L2',
      detail:
        'chat/completions 接受 3 张参考图并已返回生成图片：正式出图将按 Beauty、Depth、Normal 顺序提供当前模型视图。',
      attempts: ctx.attempts,
      reason: 'ok',
    }
  }

  // 三条路径全部失败：先区分「鉴权问题」，再区分「网络问题」，剩下的才是能力未知
  throwIfAuthFault(ctx.attempts)

  const networkFault = findNetworkFault(ctx.attempts)
  if (allNetworkFault(ctx.attempts)) {
    // 一个请求都没到达服务端：这是网络环境问题，不是能力问题。
    // 等级仍然只能是 UNKNOWN —— 不能因为网络不通就猜它是 L3/L4。
    return {
      level: 'UNKNOWN',
      detail:
        '网络不可达或 TLS 握手失败，请检查 Base URL 与网络环境' +
        `（${networkFault?.note ?? '所有请求均失败'}）。` +
        '网络恢复后重新探测才能确认能力等级。',
      attempts: ctx.attempts,
      reason: 'network',
    }
  }

  const partialNetworkNote = networkFault
    ? `（另有请求未能到达服务端：${networkFault.note}，建议先排查网络）`
    : ''

  return {
    level: 'UNKNOWN',
    detail:
      '未确认可用的图像生成路径：images/edits 与 chat/completions(多图) 均未能返回生成图片。' +
      '请确认模型名及网关的图像生成能力——能力未确认时不允许降级硬走。' +
      partialNetworkNote,
    attempts: ctx.attempts,
    reason: 'capability',
  }
}

/* ------------------------------------------------------------------ *
 * 一键补齐：连通性 + 能力等级
 * ------------------------------------------------------------------ */

export interface ResolvedCapability {
  /** 连通性是否通过 */
  connected: boolean
  connectionMessage: string
  level: Capability
  source: 'cached' | 'probed' | null
  detail: string
  attempts: ProbeAttempt[]
  /** 流程停在哪一步：connection = 连通性没过；probe = 连通了但能力未确认；done = 拿到了等级 */
  stage: 'connection' | 'probe' | 'done'
  /** 命中 30 天缓存时的记录时间 */
  cachedAt?: number
}

export interface ResolveOptions {
  signal?: AbortSignal
  /** 阶段回调，供 UI 显示「正在测连通性 / 正在探能力」而不是干等 */
  onStage?: (stage: 'connection' | 'probe', message: string) => void
  /** 连通性测试超时，默认 10s（与手动测试保持一致） */
  testTimeoutMs?: number
}

/**
 * 一键把端点带到「可出图」状态：连通性 → 30 天缓存 → 实际能力探测。
 *
 * 存在的理由：原来的门禁要求用户**先手动**点「测试连通性」再点「测试生成能力」，
 * 两步都没点之前出图按钮永远是灰的。用户看到的只是「按钮点不动」，
 * 代码里是 `connectionVerified && capability !== 'UNKNOWN'` 两道锁。
 * 现在把这三步收敛成一个可被生图流程直接 await 的函数：点生成时后端自动补齐，
 * 手动测试按钮仍然保留（想提前验证或复测时用）。
 *
 * 与手动探测的差异：这里**不会**清掉已有的能力缓存 —— 自动流程的目的是「能出图」，
 * 不是「重新判定能力」。真要强制重测，走 EndpointPanel 的「重新测试生成能力」。
 *
 * 失败语义：连通性 / 鉴权失败会直接抛 EndpointError（携带 status，UI 可区分网络与
 * key 问题）；能力探测不出结果不抛，返回 level='UNKNOWN' 与探测明细，由调用方决定
 * 是否继续。
 */
export async function resolveCapability(
  cfg: EndpointConfig,
  opts: ResolveOptions = {},
): Promise<ResolvedCapability> {
  const ready = isEndpointReady(cfg)
  if (!ready.ok) {
    throw new EndpointError(`端点信息不完整，缺少：${ready.missing.join(' / ')}`)
  }

  opts.onStage?.('connection', '正在测试端点连通性…')
  const connection = await testConnection(cfg, opts.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS, opts.signal)
  opts.signal?.throwIfAborted()

  // 连通性过了先看缓存：同端点 + 同模型 + 同凭据的 30 天内结论可以直接复用，
  // 不为了一次出图再打三次可能计费的图像请求。
  const cached = await loadCachedCapabilityInfo(cfg)
  if (cached) {
    return {
      connected: true,
      connectionMessage: connection.message,
      level: cached.level,
      source: 'cached',
      detail: `复用 ${new Date(cached.checkedAt).toLocaleString()} 的能力探测结果（${cached.level}），30 天内有效。`,
      attempts: [],
      stage: 'done',
      cachedAt: cached.checkedAt,
    }
  }

  opts.onStage?.('probe', '首次使用该端点，正在探测图像生成能力…')
  const probe = await probeCapability(cfg, opts.signal)
  opts.signal?.throwIfAborted()
  if (probe.level === 'UNKNOWN') {
    return {
      connected: true,
      connectionMessage: connection.message,
      level: 'UNKNOWN',
      source: null,
      detail: probe.detail,
      attempts: probe.attempts,
      stage: 'probe',
    }
  }

  await saveCachedCapability(cfg, probe.level)
  return {
    connected: true,
    connectionMessage: connection.message,
    level: probe.level,
    source: 'probed',
    detail: probe.detail,
    attempts: probe.attempts,
    stage: 'done',
  }
}

/* ------------------------------------------------------------------ *
 * 提示词与材质描述
 * ------------------------------------------------------------------ */

export const PROMPT_TEMPLATE =
  '写实白底产品商业摄影照片，以输入的 CAD 渲染参考图作为主体唯一造型依据；{材质描述}。' +
  '白色或浅灰色无缝影棚背景；有预设时严格按所选白底方案处理背景、地面与阴影，未指定方案时使用纯白无缝背景与轻柔自然的接触阴影。' +
  '大面积柔光主光从左前上方照入，右侧弱补光，光向一致、光比自然；采用接近真实产品摄影的中长焦透视，主体完整入画、居中并留有适度空间，' +
  '产品整体清晰对焦，真实呈现材质高光与细微明暗过渡，中性白平衡、自然反差，不过曝、不虚假锐化。' +
  '严格保持参考模型的几何结构、轮廓、比例、孔位、边界与部件关系；保留参考图中各部件已设置的颜色和材质。' +
  '只允许光照产生合理的高光与反射，不得新增、删减、遮挡或重设计结构，不得添加参考图中不存在的纹理、磨损、文字或标志。'

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = (hex || '').trim().replace('#', '')
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => `${c}${c}`)
          .join('')
      : h
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return { r: 185, g: 192, b: 200 }
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  }
}

export interface MaterialInput {
  color: string
  roughness: number
  metalness: number
}

/** 把当前材质参数翻译成一句人话，填进固定提示词骨架。 */
function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const d = max - min

  let h = 0
  let s = 0
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1))
    if (max === rn) h = ((gn - bn) / d) % 6
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s, l }
}

/** 按色相/饱和度/明度给中文色名。比原来的 near-black / warm champagne 具体得多 */
function colorNameZh(r: number, g: number, b: number): string {
  const { h, s, l } = rgbToHsl(r, g, b)
  // 用通道极差判灰阶：比饱和度阈值直观。#B9C0C8 极差只有 15，人眼就是浅灰，
  // 按 s=0.12 去判会被误判成「蓝」（h 落在 212°）。
  const spread = Math.max(r, g, b) - Math.min(r, g, b)

  if (l <= 0.06) return '黑'
  if (spread <= 22 || s <= 0.12) {
    if (l >= 0.92) return '纯白'
    if (l >= 0.72) return '浅灰'
    if (l >= 0.48) return '中灰'
    if (l >= 0.26) return '深灰'
    return '黑'
  }

  if (h < 16 || h >= 340) return l < 0.32 ? '深红' : '红'
  if (h < 42) return l < 0.3 ? '深棕' : l > 0.72 ? '米色' : '棕'
  if (h < 62) return l > 0.72 ? '浅黄' : '金黄'
  if (h < 92) return l > 0.7 ? '黄绿' : '橄榄绿'
  if (h < 155) return l < 0.3 ? '墨绿' : '绿'
  if (h < 195) return '青绿'
  if (h < 255) return l < 0.3 ? '深蓝' : '蓝'
  if (h < 290) return '紫'
  return '玫红'
}

export function describeMaterial(input: MaterialInput): string {
  const { r, g, b } = hexToRgb(input.color)
  const colorName = colorNameZh(r, g, b)

  let finish: string
  if (input.metalness >= 0.55) {
    if (input.roughness <= 0.25) finish = '镜面抛光金属'
    else if (input.roughness >= 0.62) finish = '喷砂金属'
    else finish = '拉丝金属'
  } else if (input.roughness <= 0.25) {
    finish = '高光注塑塑料'
  } else if (input.roughness >= 0.62) {
    finish = '哑光磨砂塑料'
  } else {
    finish = '缎面喷漆'
  }

  const hex = input.color.trim().startsWith('#')
    ? input.color.trim().toUpperCase()
    : `#${input.color.trim().toUpperCase()}`
  // 颜色必须以参考图为准：文字描述只作辅助（hex → 中文色名 → 模型理解有三重损失，
  // 若与图冲突模型会跟着文字跑，颜色就错了）
  return `${colorName}色${finish}（参考主色 ${hex}，实际颜色以参考图为准）`
}

export function buildPrompt(materialDescription: string): string {
  const desc = (materialDescription || '').trim() || '中性灰色拉丝金属'
  return PROMPT_TEMPLATE.split('{材质描述}').join(desc)
}

/**
 * 按用户选择的渲染类型构造提示词，统一锁定 CAD 几何与已设置材质。
 *
 * 后两个参数是可选的「补充项」，默认值让旧调用方行为完全不变：
 * - whiteBackgroundHint：白底模式下用户选的背景/光影预设，拼在结尾；
 * - resolutionHint：当前清晰度档位的描述，让用户在提示词框里能看见实际生效的规格。
 *   光靠 size 参数不够——L2 对话路线没有标准尺寸字段，只能靠提示词约束。
 */
export function buildRenderPrompt(
  materialDescription: string,
  style: RenderStyle,
  sceneDescription = '',
  selectionSummary = '',
  whiteBackgroundHint = '',
  resolutionHint = '',
): string {
  const selection = selectionSummary.trim() || '未单独选择对象，按整件模型处理'
  const targetInstruction =
    `当前着色对象：${selection}。` +
    '以参考图中该对象实际显示的颜色和材质为准，保留对象与其余部件的边界及颜色差异。'
  const specSuffix = resolutionHint.trim() ? `输出规格：${resolutionHint.trim()}。` : ''

  if (style === 'white-background') {
    const hint = whiteBackgroundHint.trim()
    const extra = hint ? `背景与光影：${hint}。` : ''
    return `${buildPrompt(materialDescription)}${targetInstruction}${extra}${specSuffix}`
  }

  const material = (materialDescription || '').trim() || '以输入 CAD 渲染图中的颜色和表面材质为准'
  const scene =
    sceneDescription.trim() ||
    '现代工业设计展示空间的实景摄影布置，产品置于简洁哑光展台，柔和自然光，背景干净克制'
  return (
    `写实产品场景摄影照片。场景与光照：${scene}。材质与颜色：${material}。${targetInstruction}` +
    '以输入 CAD 渲染参考图作为主体外观的最高优先级依据，完整保持几何结构、轮廓、比例、孔位、边界和部件装配关系；' +
    '准确保留参考图中每个部件已设置的颜色与材质，不增删、遮挡、重设计或扭曲结构，也不凭空添加纹理、磨损、文字或标志。' +
    '只保留参考图中的产品主体：把参考图原有的白底、灰底、影棚地面和原背景全部替换为上述场景，成片里不得残留原背景、白边或抠图痕迹。' +
    '成片应像真实相机拍摄：按产品实际尺度选择自然透视，主体完整入画并清晰对焦；产品与承托面的接触和重力关系可信，' +
    '主光方向、阴影软硬及环境反射彼此一致，曝光、白平衡和表面高光自然。' +
    '画面光影以场景主光为准：不沿用参考图的影棚布光，产品表面按场景环境重新受光并带上一致的环境反光与落影。' +
    '背景只用于交代环境，保持克制并适度虚化，不抢主体。' +
    // 场景图允许更换机位，但只能改变观察角度和构图，不改变 CAD 形体。
    '根据真实使用场景安排机位，可平视、轻微俯视或轻微仰视，不必照搬参考图的三维展示角度；' +
    '避免悬浮、穿插、夸张广角透视、过强轮廓光、虚假镜面反射和戏剧化光效。视角调整仅限机位与构图，产品形体、比例与细节不得改变。' +
    specSuffix
  )
}

/* ------------------------------------------------------------------ *
 * 图像工具
 * ------------------------------------------------------------------ */

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new EndpointError('参考图解码失败'))
    img.src = src
  })
}

/** 横向拼接多张图（等高，宽度按比例），用于 L3 的三联图。 */
export async function composeTriptych(dataUrls: string[], targetHeight = 1024): Promise<string> {
  const usable = dataUrls.filter(Boolean)
  if (usable.length === 0) throw new EndpointError('三联图缺少输入通道')

  const images = await Promise.all(usable.map(loadImage))
  const height = Math.max(64, Math.min(targetHeight, 2048))
  const widths = images.map((img) => {
    const ratio = img.width > 0 && img.height > 0 ? img.width / img.height : 1
    return Math.max(16, Math.round(height * ratio))
  })
  const totalWidth = widths.reduce((sum, w) => sum + w, 0)

  const canvas = document.createElement('canvas')
  canvas.width = totalWidth
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new EndpointError('当前浏览器不支持 2D canvas，无法拼接三联图')
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, totalWidth, height)

  let x = 0
  images.forEach((img, i) => {
    ctx.drawImage(img, x, 0, widths[i], height)
    x += widths[i]
  })

  return canvas.toDataURL('image/png')
}

const DATA_URL_RE = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g
/** 带图片扩展名的 http 链接（严格匹配） */
const HTTP_IMAGE_RE = /https?:\/\/[^\s"'<>()]+?\.(?:png|jpe?g|webp|gif)(?:\?[^\s"'<>()]*)?/gi
/** markdown 图片：![alt](url) —— 出现这个语法基本可以确定是图 */
const MD_IMAGE_RE = /!\[[^\]]*\]\(\s*<?(https?:\/\/[^\s)>"']+)>?\s*\)/gi
/** <img src="url"> */
const HTML_IMG_RE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi
/** 宽松的裸链接，只用来识别「签名 CDN」那种没有扩展名的图片地址 */
const LOOSE_URL_RE = /https?:\/\/[^\s"'<>()[\]{}\\]+/gi
/** URL 尾部可能粘上的标点（中英文都算），匹配后要剥掉 */
const TRAILING_PUNCT_RE = /[),.;:!?'"，。、；：！？）】」』”’…]+$/u
/**
 * 裸链接算不算图片：只认**加密签名**参数。
 *
 * 曾经收过 token / se / image 三个弱参数，结果是普通网页链接被当成图片
 * （`/help?token=abc`、`/page?se=2`、`/x?image=1`），模型拒答时 UI 会多出
 * 一张碎图卡，点下载还会把文档页 window.open 出去。所以收窄到强签名：
 * - `signature=` / `sig=`  → volces/ark、Azure SAS（SAS 必然同时带 sig）
 * - `x-amz-*`              → S3 presigned（Signature / Credential / Date）
 * - `expires=`             → 与签名成对出现，单独出现也基本只有 CDN 会用
 */
const SIGNED_IMAGE_PARAM_RE = /[?&](?:signature|sig|expires|x-amz-[a-z0-9-]+|response-content-type)=/i

/**
 * 从一个字符串里刨出图片 URL。
 *
 * 两条并列的「确定性信号」，命中即收（不需要谁给谁让路）：
 * 1. 结构信号：markdown 图片语法 `![](url)`、`<img src>`、带图片扩展名的链接
 * 2. 签名信号：裸链接上带 signature / sig / expires / x-amz-* 参数
 *
 * 两条都没命中就返回空数组 —— 宁可返回空、让上层报「模型返回里没有图片」，
 * 也不要把正文里的帮助文档链接当成图，那会变成一张碎图卡 + 一个可疑的下载。
 *
 * 为什么需要第 2 条：聊天式图像模型常把签名 CDN 链接直接写进正文，
 * 形态是 https://host/20241120/uuid?Expires=…&Signature=…，**没有扩展名**，
 * 只靠「.png 结尾」判断会一条都取不到 —— 图生成成功，用户却拿不到。
 */
function extractImageUrls(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(MD_IMAGE_RE)) out.push(m[1])
  for (const m of text.matchAll(HTML_IMG_RE)) out.push(m[1])
  for (const m of text.matchAll(HTTP_IMAGE_RE)) out.push(m[0])

  for (const m of text.matchAll(LOOSE_URL_RE)) {
    const candidate = m[0].replace(TRAILING_PUNCT_RE, '')
    if (candidate.length < 10) continue
    if (!SIGNED_IMAGE_PARAM_RE.test(candidate)) continue
    out.push(candidate)
  }

  return out
}

/**
 * 正文里出现过的所有 http(s) 链接（最多 max 条，**不过图片白名单**）。
 *
 * 只用于「一张图都没识别出来」的报错兜底：把链接原样列给用户手动确认，
 * 既不让链接信息丢在散文里，也不会因为收了它而产出一张破图。
 */
export function extractLooseUrls(text: string, max = 3): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of (text || '').matchAll(LOOSE_URL_RE)) {
    const candidate = m[0].replace(TRAILING_PUNCT_RE, '')
    if (candidate.length < 10 || seen.has(candidate)) continue
    seen.add(candidate)
    out.push(candidate)
    if (out.length >= max) break
  }
  return out
}

const HTTP_URL_RE = /^https?:\/\//i

/** 同 path 去重用的键：origin + pathname，忽略 query 与尾部斜杠。 */
function samePathKey(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '')
  } catch {
    return url.split('?')[0].replace(/\/+$/, '')
  }
}

/** 链接是否带强签名参数（鉴权参数，不是版本参数）。 */
function hasStrongSignature(url: string): boolean {
  return SIGNED_IMAGE_PARAM_RE.test(url)
}

/**
 * 同 path 去重：**只在「签名状态不一致」时才合并**。
 *
 * 为什么需要：模型常把同一张图既贴 markdown 又贴签名直链，
 * `![](https://cdn/a.jpg)` 与 `https://cdn/a.jpg?Signature=…` 字符串不同，
 * 按完整 URL 去重会剩下两条 —— 用户会看到两张一样的卡片、下载两份。
 *
 * 为什么只在签名状态不一致时合并（而不是一律按 pathname 合并）：
 * query 在很多 CDN 上是**图片内容**的一部分，不是鉴权参数——
 *   · 动态图片端点：`image.php?id=1` 与 `image.php?id=2` 是两张图
 *   · 尺寸变体：`p/1.png?w=512` 与 `p/1.png?w=1024`（Imgix / WordPress / 阿里 OSS）
 * 一刀切按 pathname 合并会把它们静默吃掉，用户只会说「只出了一张」，
 * 日志里没有任何错误。而「一条带签名、一条不带」是唯一能确定的
 * 「同一资源的两种引用」，此时保留带签名的那条即可。
 *
 * 顺带：缩略图与原图在 CDN 上通常是不同 path（`thumb/a.jpg` vs `full/a.jpg`），
 * pathname 不同就不会被合并；data: URL 不参与合并（内容本身就是唯一标识）。
 */
function dedupeByPath(urls: string[]): string[] {
  const groups = new Map<string, number[]>()

  urls.forEach((url, i) => {
    if (!HTTP_URL_RE.test(url)) return // data: URL 不参与合并
    const key = samePathKey(url)
    const list = groups.get(key)
    if (list) list.push(i)
    else groups.set(key, [i])
  })

  const drop = new Set<number>()
  for (const indices of groups.values()) {
    if (indices.length < 2) continue
    const signed = indices.filter((i) => hasStrongSignature(urls[i]))
    // 全签名（不同鉴权对象，可能是不同图）或全无签名（可能是尺寸变体）→ 都不合并
    if (signed.length === 0 || signed.length === indices.length) continue
    // 混合：只保留带签名的，无签名的视为同一资源的预览引用
    for (const i of indices) {
      if (!hasStrongSignature(urls[i])) drop.add(i)
    }
  }

  return urls.filter((_, i) => !drop.has(i))
}

/**
 * 从任意响应结构里刨出图片：兼容 data[].b64_json、data[].url、
 * choices[].message.content（字符串或分段数组）、markdown 图片等。
 *
 * 注意自由文本里的裸链接：聊天式模型经常把签名 CDN 链接直接写在正文或
 * markdown 里，而这类链接**没有扩展名**（https://…/uuid?Signature=…），
 * 所以不能只靠「.png 结尾」判断，否则图生成成功却一条都取不到。
 */
export function collectImages(payload: unknown): string[] {
  const found: string[] = []
  const seen = new Set<string>()

  const push = (url: string) => {
    const clean = url.trim().replace(/\s+/g, '')
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    found.push(clean)
  }

  const visit = (value: unknown, depth: number): void => {
    if (value == null || depth > 8) return
    if (typeof value === 'string') {
      const dataMatches = value.match(DATA_URL_RE)
      if (dataMatches) for (const m of dataMatches) push(m)
      for (const url of extractImageUrls(value)) push(url)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (typeof value === 'object') {
      const obj = value as Record<string, unknown>
      const b64 = obj.b64_json
      if (typeof b64 === 'string' && b64.length > 32) {
        push(b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64.replace(/\s+/g, '')}`)
      }
      const url = obj.url
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) push(url)
      for (const key of Object.keys(obj)) {
        if (key === 'b64_json' || key === 'url') continue
        visit(obj[key], depth + 1)
      }
    }
  }

  visit(payload, 0)
  return dedupeByPath(found)
}

/* ------------------------------------------------------------------ *
 * 生图
 * ------------------------------------------------------------------ */

export interface GenerateImages {
  /**
   * 全部可选：generateImages / buildL2Request 内部对每个缺失通道都有
   * 显式分支（L2 至少一张、L3 要三张、L4 要 beauty），把 beauty 设成必填
   * 会让「一张都没有」这条分支在类型上不可达，调用方也没法主动传空。
   */
  beauty?: string
  depth?: string
  normal?: string
  albedo?: string
  mask?: string
}

export interface GenerateRequest {
  editMask?: string
  /** Retouch an existing photograph instead of conditioning on CAD passes. */
  photoEdit?: boolean
  signal?: AbortSignal
  prompt: string
  images: GenerateImages
  /** 清晰度档位；缺省按标准档，保证旧调用方行为不变 */
  resolution?: ResolutionId
}

export interface GeneratedImage {
  id: string
  dataUrl: string
  /** 走的是哪条路径，展示在结果卡片上 */
  route: string
  /** 实际请求的尺寸（可能因网关限制降级过） */
  appliedSize?: string
  /** 是否发生尺寸降级 —— UI 需要如实告诉用户，而不是假装按所选档位出图 */
  degraded?: boolean
  /** 是否有硬参数控制尺寸。L2 对话路线没有标准 size 字段，只能靠提示词约束 */
  sizeControlled?: boolean
}

interface ImagesEditsInput {
  signal?: AbortSignal
  image: string
  mask?: string
  prompt: string
  label: string
  /** 目标尺寸（来自清晰度档位）。网关拒绝时自动降级重试。 */
  size: string
}

/** 降级目标：兼容性最好的尺寸，几乎所有 OpenAI 兼容网关都吃。 */
export const FALLBACK_IMAGE_SIZE = '1024x1024'

/**
 * 判断失败是否属于「尺寸不被接受」。
 *
 * 为什么要分这么细：加了清晰度选项后，用户选 2048 而网关只支持 1024，
 * 直接把 400 甩给用户等于「新功能一用就报错」。但也不能对所有失败都重试
 * —— 401/403/内容审核拒答重试一次纯属浪费一次计费请求。
 *
 * 判据：状态码是 400/422/413 **且** 错误正文里提到尺寸类关键词。
 * 正文拿不到时（网关回了空 body）只按状态码保守判断 422 —— 422 基本只会是
 * 参数校验失败，重试一次成本可接受。
 */
function looksLikeSizeRejection(status: number, body: string): boolean {
  if (status !== 400 && status !== 422 && status !== 413) return false
  if (!body.trim()) return status === 422
  return /size|resolution|dimension|width|height|像素|尺寸|分辨率/i.test(body)
}

/** 网关不认识 response_format → 去掉该字段再重试一次（老网关 / 部分中转会直接 400）。 */
function looksLikeResponseFormatRejection(status: number, body: string): boolean {
  if (status !== 400 && status !== 422) return false
  return /response_format|b64_json|unknown (parameter|argument|field)|unrecognized|extra (field|input|parameter)|unsupported (parameter|field)|invalid (parameter|field)/i.test(
    body,
  )
}

async function callImagesEdits(
  cfg: EndpointConfig,
  input: ImagesEditsInput,
): Promise<{ images: string[]; raw: unknown; appliedSize: string; degraded: boolean }> {
  const attempt = async (size: string, wantB64: boolean) => {
    const form = new FormData()
    form.append('model', cfg.model)
    form.append('prompt', input.prompt)
    form.append('image', dataUrlToFile(input.image, 'image.png'))
    if (input.mask) form.append('mask', dataUrlToFile(input.mask, 'mask.png'))
    form.append('n', '1')
    form.append('size', size)
    // 优先要求 base64：不少网关默认回图片外链，浏览器合成阶段会因跨域拦截读不到图
    if (wantB64) form.append('response_format', 'b64_json')

    const res = await request(
      apiUrl(cfg.baseUrl, '/v1/images/edits'),
      { method: 'POST', headers: authHeaders(cfg.apiKey), body: form, signal: input.signal },
      { timeoutMs: cfg.timeoutMs, apiKey: cfg.apiKey },
    )
    return res
  }

  let size = input.size,
    degraded = false,
    wantB64 = true
  let res = await attempt(size, wantB64)

  if (!res.ok) {
    let detail = await readErrorBody(res, cfg.apiKey)
    // 1) 先处理 response_format 不被接受：去掉字段按原样重试
    if (wantB64 && looksLikeResponseFormatRejection(res.status, detail)) {
      wantB64 = false
      res = await attempt(size, wantB64)
      if (!res.ok) detail = await readErrorBody(res, cfg.apiKey)
    }
    // 2) 只对「尺寸不被接受」降级一次；其它失败（鉴权、审核、限流）原样上抛
    if (!res.ok) {
      if (size !== FALLBACK_IMAGE_SIZE && looksLikeSizeRejection(res.status, detail)) {
        degraded = true
        size = FALLBACK_IMAGE_SIZE
        res = await attempt(size, wantB64)
        if (res.ok) {
          const raw: unknown = await res.json()
          return { images: collectImages(raw), raw, appliedSize: size, degraded }
        }
        const retryDetail = await readErrorBody(res, cfg.apiKey)
        throw new EndpointError(
          `${input.label} 失败 · 目标尺寸 ${input.size} 被网关拒绝，降级到 ${FALLBACK_IMAGE_SIZE} 仍失败 · ` +
            `HTTP ${res.status}${retryDetail ? ` · ${retryDetail}` : ''}`,
          res.status,
        )
      }
      throw new EndpointError(
        `${input.label} 失败 · HTTP ${res.status}${detail ? ` · ${detail}` : ''}`,
        res.status,
      )
    }
  }

  const raw: unknown = await res.json()
  return { images: collectImages(raw), raw, appliedSize: size, degraded }
}

async function callChatCompletions(
  cfg: EndpointConfig,
  prompt: string,
  images: string[],
  signal?: AbortSignal,
): Promise<{ images: string[]; text: string }> {
  const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }]
  for (const url of images) {
    content.push({ type: 'image_url', image_url: { url } })
  }

  const res = await request(
    apiUrl(cfg.baseUrl, '/v1/chat/completions'),
    {
      method: 'POST',
      signal,
      headers: { ...authHeaders(cfg.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'user', content }],
        modalities: ['image', 'text'],
      }),
    },
    { timeoutMs: cfg.timeoutMs, apiKey: cfg.apiKey },
  )

  if (!res.ok) {
    const detail = await readErrorBody(res, cfg.apiKey)
    throw new EndpointError(`对话生图失败 · HTTP ${res.status}${detail ? ` · ${detail}` : ''}`, res.status)
  }

  const raw: unknown = await res.json()
  const collected = collectImages(raw)

  let text = ''
  const choices = (raw as { choices?: Array<{ message?: { content?: unknown } }> }).choices
  const firstContent = choices?.[0]?.message?.content
  if (typeof firstContent === 'string') text = firstContent.slice(0, 400)

  return { images: collected, text }
}

/**
 * L2 参考图的语义标签。顺序固定为 beauty → depth → normal，
 * 与 `buildL2Request` 里 refs 的拼装共用同一份定义，因此说明里的编号
 * 永远和实际发送的图序一致。
 *
 * 为什么必须带说明：不加的话模型只看到几张图连在一起，分不清哪张是成品
 * 参考、哪张是几何约束，很可能把 depth/normal 当成两张风格化的图去「参考」，
 * L2 的几何控制力等于作废（这是 L2 与「随便找张图当 input」的唯一区别）。
 */
const L2_IMAGE_LABELS: ReadonlyArray<{
  key: 'beauty' | 'depth' | 'normal'
  text: string
}> = [
  {
    key: 'beauty',
    text: '产品渲染成品图 —— 外观、颜色与材质以此为准',
  },
  {
    key: 'depth',
    text: '深度图 —— 描述几何起伏与遮挡关系，轮廓和比例必须严格保持',
  },
  {
    key: 'normal',
    text: '视空间法线图 —— 描述表面朝向，用于判断面与面之间的转折',
  },
]

export interface L2RequestParts {
  /** 按 beauty → depth → normal 顺序、只保留实际存在的通道 */
  refs: string[]
  /** 与 refs 严格对应的说明文本（编号从 1 开始） */
  prompt: string
}

/**
 * 构造 L2 的参考图数组与提示词。
 *
 * 关键点：**编号必须跟着实际传入的图走**。通道缺失时（比如没有 normal）
 * refs 只剩 2 张，此时若硬写「第三张是法线图」，模型看到的第 3 张并不存在；
 * 更糟的是 beauty 缺失时第 1 张其实是深度图，硬编码会把深度图说成成品图
 * —— 比不说更误导。所以标签由实际存在的通道动态生成，refs 与标签共用
 * 同一个 filter，编号不可能错位。
 */
export function buildL2Request(images: GenerateImages, basePrompt: string): L2RequestParts {
  const present = L2_IMAGE_LABELS.filter((label) => {
    const url = images[label.key]
    return typeof url === 'string' && url.length > 0
  })
  const refs = present.map((label) => images[label.key] as string)

  const base = (basePrompt || '').trim().replace(/[.。]$/, '')
  if (present.length === 0) return { refs, prompt: base }

  const legend = present.map((label, i) => `（${i + 1}）${label.text}`).join('；')

  const intro = present.length > 1 ? `以下 ${present.length} 张参考图按此顺序提供：` : '提供 1 张参考图：'

  // 结尾句必须只提实际传过去的参考图：只有 depth 时说「深度图和法线图」
  // 等于告诉模型有一张不存在的法线图（和上面硬编码编号是同一类错误，只是位置在句尾）
  const hasDepth = present.some((l) => l.key === 'depth')
  const hasNormal = present.some((l) => l.key === 'normal')
  const closing =
    hasDepth && hasNormal
      ? '生成结果的形体必须与深度图和法线图保持一致。'
      : hasDepth
        ? '生成结果的形体必须与深度图保持一致。'
        : hasNormal
          ? '生成结果的形体必须与法线图保持一致。'
          : '生成结果的形体必须与参考图完全一致。'

  return { refs, prompt: `${base}。${intro}${legend}。${closing}` }
}

/**
 * 按能力等级选路径生图。
 * - L2：chat/completions，content 数组里塞 [提示词, beauty, depth, normal]
 * - L3：depth|normal|albedo 横向三联 → images/edits
 * - L4：images/edits，只提交当前视角的 beauty 外观参考图；PartMask 不作为 API mask
 * UNKNOWN 一律抛错，绝不猜一个能跑的路径然后静默失败。
 *
 * 清晰度（req.resolution）在三条路径上的落点不同，必须说清楚：
 * - L3 / L4：`size` 直接随请求发出，是最硬的控制；被网关拒绝会自动降级重试。
 * - L2：chat/completions 没有标准尺寸字段，只能靠提示词 + 参考图采样精度。
 *   所以 L2 结果的 sizeControlled 为 false，UI 不能谎称尺寸已生效。
 */
export async function generateImages(
  cfg: EndpointConfig,
  level: Capability,
  req: GenerateRequest,
): Promise<GeneratedImage[]> {
  const ready = isEndpointReady(cfg)
  if (!ready.ok) {
    throw new EndpointError(`尚未配置生图端点，缺少：${ready.missing.join(' / ')}`)
  }
  if (level === 'UNKNOWN') {
    throw new EndpointError('能力等级未确认（UNKNOWN）：请先在「端点配置」里做一次能力探测')
  }

  const resolution = resolutionById(req.resolution)
  let urls: string[] = []
  let route = ''
  let appliedSize = resolution.size
  let degraded = false
  let sizeControlled = true

  if (level === 'L2') {
    // refs 与说明文本由同一个 filter 产出，编号不可能与实际图序错位
    const { refs, prompt: l2Prompt } = buildL2Request(req.images, req.prompt)
    if (refs.length === 0) throw new EndpointError('缺少 beauty/depth/normal 参考图，请先生成通道图')
    route = 'L2 · chat/completions 多图'
    const { images, text } = await callChatCompletions(cfg, l2Prompt, refs, req.signal)
    urls = images
    // 对话接口没有 size 字段，尺寸只能靠提示词和参考图精度约束
    appliedSize = `${resolution.captureSize} 参考图 · 提示词约束`
    sizeControlled = false
    if (urls.length === 0) {
      // 一张图都没识别出来：把正文里出现过的链接列出来，用户还能手动打开确认，
      // 但绝不能把它们当成图片返回（那会变成一张破图 + 一个可疑的下载）
      const loose = extractLooseUrls(text)
      const detail =
        loose.length > 0
          ? '模型返回里没有图片。正文里检测到以下链接，但无法确认是图片，可手动打开确认：\n' +
            loose.map((u) => `- ${u}`).join('\n')
          : `模型返回里没有图片${text ? `，只回了文本：${text}` : ''}`
      throw new EndpointError(redact(detail, cfg.apiKey))
    }
  } else if (level === 'L3' && !req.photoEdit) {
    const panels = [req.images.depth, req.images.normal, req.images.albedo].filter(
      (u): u is string => typeof u === 'string' && u.length > 0,
    )
    if (panels.length < 3) throw new EndpointError('缺少 depth/normal/albedo，无法拼三联图')
    route = 'L3 · images/edits 单图（三联 depth|normal|albedo）'
    // 三联图高度跟随清晰度档位：草稿档拼 1024，高清/超清拼 2048
    const triptych = await composeTriptych(panels, resolution.captureSize)
    const prompt =
      `${req.prompt}。输入是一张横排三联参考图，从左到右依次为：深度图、视空间法线图、反照率图。` +
      `请按提示词描述重建完整成片（场景、背景与光影以提示词为准），产品形体必须与深度图和法线图一致，不要保留输入图的黑底或原背景。`
    const result = await callImagesEdits(cfg, {
      signal: req.signal,
      image: triptych,
      prompt,
      label: '三联图重绘',
      size: resolution.size,
    })
    urls = result.images
    appliedSize = result.appliedSize
    degraded = result.degraded
    if (urls.length === 0) throw new EndpointError('images/edits 未返回任何图片')
  } else {
    if (!req.images.beauty) throw new EndpointError('缺少 beauty 参考图，请先生成通道图')
    route = `${level} · images/edits 外观参考图`
    const result = await callImagesEdits(cfg, {
      signal: req.signal,
      image: req.images.beauty,
      mask: req.editMask,
      prompt: req.prompt,
      label: '外观参考图重绘',
      size: resolution.size,
    })
    urls = result.images
    appliedSize = result.appliedSize
    degraded = result.degraded
    if (urls.length === 0) throw new EndpointError('images/edits 未返回任何图片')
  }

  return urls.map((dataUrl, i) => ({
    id: `${Date.now()}-${i}`,
    dataUrl,
    route,
    appliedSize,
    degraded,
    sizeControlled,
  }))
}

/** 下载单张生成结果（http 图片走新标签，dataURL 走 a[download]）。 */
export function downloadGenerated(image: GeneratedImage, fileName: string): void {
  if (image.dataUrl.startsWith('data:')) {
    const a = document.createElement('a')
    a.href = image.dataUrl
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    return
  }
  window.open(image.dataUrl, '_blank', 'noopener')
}
