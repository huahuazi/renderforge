/**
 * 清晰度档位 / 场景预设 / 一键补齐能力（provider.ts 的增量能力）
 *
 * 重点覆盖两件事：
 * 1. 「选中档位 → 真的进了请求」——只改 UI 不改请求等于骗人；
 * 2. 网关不接受目标尺寸时必须自动降级，不能把 400 直接甩给用户。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_RESOLUTION_ID,
  FALLBACK_IMAGE_SIZE,
  RESOLUTIONS,
  SCENE_PRESETS,
  WHITE_BACKGROUND_PRESETS,
  buildRenderPrompt,
  generateImages,
  normalizeEndpoint,
  resolutionById,
  resolveCapability,
  saveCachedCapability,
  type EndpointConfig,
  type GenerateImages,
} from '../provider'
import {
  FAKE_PNG_DATA_URL,
  createTestEnv,
  expectEndpointError,
  mockResponse,
} from './helpers/env'

const KEY = 'sk-abcdef1234f2a'

const env = createTestEnv()

const cfg = (patch: Partial<EndpointConfig> = {}): EndpointConfig =>
  normalizeEndpoint({
    baseUrl: 'https://api.example.com/v1',
    apiKey: KEY,
    model: 'gpt-image-1',
    timeoutMs: 5000,
    ...patch,
  })

const IMAGES: GenerateImages = {
  beauty: FAKE_PNG_DATA_URL,
  depth: FAKE_PNG_DATA_URL,
  normal: FAKE_PNG_DATA_URL,
  albedo: FAKE_PNG_DATA_URL,
  mask: FAKE_PNG_DATA_URL,
}

const formValue = (body: unknown, key: string): string | null =>
  body && typeof (body as FormData).get === 'function'
    ? ((body as FormData).get(key) as string | null)
    : null

const PNG_B64 = 'A'.repeat(80)
const imagePayload = { data: [{ b64_json: PNG_B64 }] }

beforeEach(() => {
  env.install()
  env.reset()
})

afterEach(() => {
  env.restore()
})

/* ------------------------------------------------------------------ */

describe('清晰度档位表', () => {
  it('四档齐全，id 唯一，且默认档存在于表中', () => {
    expect(RESOLUTIONS).toHaveLength(4)
    expect(new Set(RESOLUTIONS.map((r) => r.id)).size).toBe(4)
    expect(RESOLUTIONS.some((r) => r.id === DEFAULT_RESOLUTION_ID)).toBe(true)
  })

  it('尺寸与参考图精度都随档位单调不降', () => {
    const sizes = RESOLUTIONS.map((r) => Number(r.size.split('x')[0]))
    const captures = RESOLUTIONS.map((r) => r.captureSize)
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]).toBeGreaterThanOrEqual(sizes[i - 1])
      expect(captures[i]).toBeGreaterThanOrEqual(captures[i - 1])
    }
  })

  it('每档都有可展示的标签、规格说明与提示词描述', () => {
    for (const r of RESOLUTIONS) {
      expect(r.label.trim().length).toBeGreaterThan(0)
      expect(r.note.trim().length).toBeGreaterThan(0)
      expect(r.promptHint.trim().length).toBeGreaterThan(0)
      expect(r.size).toMatch(/^\d+x\d+$/)
      expect(r.captureSize).toBeGreaterThanOrEqual(1024)
    }
  })

  it('未知档位回落到默认档，不返回 undefined', () => {
    expect(resolutionById(undefined).id).toBe(DEFAULT_RESOLUTION_ID)
    expect(resolutionById('nope' as never).id).toBe(DEFAULT_RESOLUTION_ID)
  })
})

/* ------------------------------------------------------------------ */

describe('提示词注入', () => {
  it('清晰度描述会出现在提示词里，让用户在文本框看得到实际规格', () => {
    const hint = resolutionById('ultra').promptHint
    const white = buildRenderPrompt('红色哑光塑料', 'white-background', '', '', '', hint)
    const scene = buildRenderPrompt('红色哑光塑料', 'scene', '深色展台', '', '', hint)
    expect(white).toContain('输出规格：')
    expect(white).toContain(hint)
    expect(scene).toContain(hint)
  })

  it('白底预设描述追加到白底提示词，不影响场景分支', () => {
    const preset = WHITE_BACKGROUND_PRESETS.find((p) => p.id === 'white-floating')!
    const white = buildRenderPrompt('金属', 'white-background', '', '', preset.description)
    const scene = buildRenderPrompt('金属', 'scene', '浅灰展台', '', preset.description)
    expect(white).toContain(preset.description)
    expect(scene).not.toContain(preset.description)
  })

  it('不传新增参数时保持旧行为（不出现输出规格句）', () => {
    const plain = buildRenderPrompt('金属', 'white-background')
    expect(plain).not.toContain('输出规格：')
    expect(plain).not.toContain('背景与光影：')
  })

  it('白底提示词使用真实摄影约束，并让已选预设覆盖默认阴影', () => {
    const floating = WHITE_BACKGROUND_PRESETS.find((preset) => preset.id === 'white-floating')!
    const prompt = buildRenderPrompt('灰色哑光金属', 'white-background', '', '', floating.description)

    expect(prompt).toContain('写实白底产品商业摄影照片')
    expect(prompt).toContain('光向一致、光比自然')
    expect(prompt).toContain('有预设时严格按所选白底方案')
    expect(prompt).toContain('不显示地面、支架或投影')
    expect(prompt).not.toContain('主体底部保留自然接触阴影')
  })

  it('场景提示词强调可信摄影光影与接触关系，同时锁定模型外观', () => {
    const prompt = buildRenderPrompt('蓝色哑光塑料', 'scene', '窗边自然光，浅木桌面')

    expect(prompt).toContain('写实产品场景摄影照片')
    expect(prompt).toContain('产品与承托面的接触和重力关系可信')
    expect(prompt).toContain('主光方向、阴影软硬及环境反射彼此一致')
    expect(prompt).toContain('完整保持几何结构、轮廓、比例、孔位')
    expect(prompt).toContain('不凭空添加纹理、磨损、文字或标志')
  })
})

/* ------------------------------------------------------------------ */

describe('场景预设', () => {
  it('白底与场景两组数量符合设计，且 id 全局唯一', () => {
    expect(WHITE_BACKGROUND_PRESETS.length).toBeGreaterThanOrEqual(3)
    expect(SCENE_PRESETS.length).toBeGreaterThanOrEqual(8)
    const all = [...WHITE_BACKGROUND_PRESETS, ...SCENE_PRESETS].map((p) => p.id)
    expect(new Set(all).size).toBe(all.length)
  })

  it('每条预设的描述都足够具体，不是四个字的空壳', () => {
    for (const p of [...WHITE_BACKGROUND_PRESETS, ...SCENE_PRESETS]) {
      expect(p.label.trim().length).toBeGreaterThan(1)
      expect(p.hint.trim().length).toBeGreaterThan(3)
      // 「温馨客厅」这种 4 字描述对图像模型几乎等于没说，强制要求长描述
      expect(p.description.trim().length).toBeGreaterThan(20)
    }
  })

  it('场景预设覆盖常见行业场景', () => {
    const ids = SCENE_PRESETS.map((p) => p.id)
    for (const required of ['living-room', 'workshop', 'outdoor', 'expo', 'dark-hero']) {
      expect(ids).toContain(required)
    }
  })

  it('摄影布景避免把粉尘、湿地反光或图纸叠加到产品上', () => {
    const byId = new Map(SCENE_PRESETS.map((preset) => [preset.id, preset]))
    expect(byId.get('workshop')?.description).not.toContain('空气中有轻微粉尘颗粒感')
    expect(byId.get('expo')?.description).toContain('地面保持干燥')
    expect(byId.get('blueprint')?.description).toContain('图纸只留在背景')
  })
})

/* ------------------------------------------------------------------ */

describe('清晰度真正作用于请求', () => {
  it('L4 把所选档位的 size 写进 images/edits', async () => {
    env.queueResponses([mockResponse(200, imagePayload)])
    const out = await generateImages(cfg(), 'L4', {
      prompt: 'p',
      images: IMAGES,
      resolution: 'ultra',
    })
    expect(formValue(env.calls[0].init.body, 'size')).toBe('2048x2048')
    expect(out[0].appliedSize).toBe('2048x2048')
    expect(out[0].degraded).toBe(false)
    expect(out[0].sizeControlled).toBe(true)
  })

  it('L3 同样带上 size', async () => {
    env.queueResponses([mockResponse(200, imagePayload)])
    await generateImages(cfg(), 'L3', { prompt: 'p', images: IMAGES, resolution: 'high' })
    expect(env.calls[0].url).toContain('/v1/images/edits')
    expect(formValue(env.calls[0].init.body, 'size')).toBe('1536x1536')
  })

  it('不传档位时按默认档发请求（向后兼容）', async () => {
    env.queueResponses([mockResponse(200, imagePayload)])
    await generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES })
    expect(formValue(env.calls[0].init.body, 'size')).toBe(resolutionById(DEFAULT_RESOLUTION_ID).size)
  })

  it('L2 没有尺寸参数，结果如实标注 sizeControlled=false', async () => {
    env.queueResponses([
      mockResponse(200, {
        choices: [{ message: { content: '![out](https://cdn.example.com/out/1.png)' } }],
      }),
    ])
    const out = await generateImages(cfg(), 'L2', {
      prompt: 'p',
      images: IMAGES,
      resolution: 'high',
    })
    expect(env.calls[0].url).toContain('/v1/chat/completions')
    expect(out[0].sizeControlled).toBe(false)
    expect(out[0].appliedSize).toContain('参考图')
  })
})

/* ------------------------------------------------------------------ */

describe('网关拒绝尺寸时自动降级', () => {
  it('400 + 提到 size → 用 1024x1024 重试一次，并标记降级', async () => {
    env.queueResponses([
      mockResponse(400, { error: { message: 'unsupported size: 2048x2048' } }),
      mockResponse(200, imagePayload),
    ])
    const out = await generateImages(cfg(), 'L4', {
      prompt: 'p',
      images: IMAGES,
      resolution: 'ultra',
    })
    expect(env.calls).toHaveLength(2)
    expect(formValue(env.calls[0].init.body, 'size')).toBe('2048x2048')
    expect(formValue(env.calls[1].init.body, 'size')).toBe(FALLBACK_IMAGE_SIZE)
    expect(out[0].degraded).toBe(true)
    expect(out[0].appliedSize).toBe(FALLBACK_IMAGE_SIZE)
    expect(out[0].dataUrl).toContain('data:image/png')
  })

  it('降级后仍失败时报错文案要说清「已降级」', async () => {
    // 队列只剩一条时所有请求都复用它 → 两次都 400
    env.queueResponses([mockResponse(400, { error: { message: 'bad size param' } })])
    const error = await expectEndpointError(
      generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES, resolution: 'high' }),
    )
    expect(env.calls).toHaveLength(2)
    expect(error.message).toContain('降级')
    expect(error.status).toBe(400)
  })

  it('与尺寸无关的 400（内容审核）不做无谓重试', async () => {
    env.queueResponses([mockResponse(400, { error: { message: 'content policy violation' } })])
    const error = await expectEndpointError(
      generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES, resolution: 'ultra' }),
    )
    expect(env.calls).toHaveLength(1)
    expect(error.status).toBe(400)
  })

  it('401 鉴权失败不重试', async () => {
    env.queueResponses([mockResponse(401, { error: { message: 'invalid api key' } })])
    await expectEndpointError(
      generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES, resolution: 'ultra' }),
    )
    expect(env.calls).toHaveLength(1)
  })
})

/* ------------------------------------------------------------------ */

class MemoryStorage {
  private readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

describe('resolveCapability 一键补齐', () => {
  let previousStorage: PropertyDescriptor | undefined

  beforeEach(() => {
    previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: new MemoryStorage(),
    })
  })

  afterEach(() => {
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('连通性失败直接抛错，不浪费图像接口调用', async () => {
    env.queueResponses([mockResponse(401, { error: { message: 'bad key' } })])
    const error = await expectEndpointError(resolveCapability(cfg()))
    expect(error.status).toBe(401)
    expect(env.calls).toHaveLength(1)
    expect(env.calls[0].url).toContain('/v1/models')
  })

  it('无缓存时实际探测并写回缓存，source=probed', async () => {
    env.queueResponses([
      mockResponse(200, { data: [{ id: 'gpt-image-1' }] }), // /models
      mockResponse(200, imagePayload), // images/edits 带 mask → L4
    ])
    const resolved = await resolveCapability(cfg())
    expect(resolved.connected).toBe(true)
    expect(resolved.level).toBe('L4')
    expect(resolved.source).toBe('probed')
    expect(resolved.stage).toBe('done')
    expect(env.calls).toHaveLength(2)
  })

  it('命中 30 天缓存时只打 /models，不重复调用计费的图像接口', async () => {
    await saveCachedCapability(cfg(), 'L3')
    env.queueResponses([mockResponse(200, { data: [{ id: 'gpt-image-1' }] })])
    const resolved = await resolveCapability(cfg())
    expect(resolved.level).toBe('L3')
    expect(resolved.source).toBe('cached')
    expect(env.calls).toHaveLength(1)
    expect(env.calls[0].url).toContain('/v1/models')
  })

  it('探测不出结果时返回 UNKNOWN 与明细，而不是假装可用', async () => {
    env.queueResponses([
      mockResponse(200, { data: [] }), // /models 通
      mockResponse(400, { error: { message: 'model does not support images' } }), // 之后全部 400
    ])
    const resolved = await resolveCapability(cfg())
    expect(resolved.level).toBe('UNKNOWN')
    expect(resolved.stage).toBe('probe')
    expect(resolved.attempts.length).toBeGreaterThan(0)
  })

  it('阶段回调会先报连通性再报能力探测', async () => {
    const stages: string[] = []
    env.queueResponses([
      mockResponse(200, { data: [] }),
      mockResponse(200, imagePayload),
    ])
    await resolveCapability(cfg(), { onStage: (stage) => stages.push(stage) })
    expect(stages).toEqual(['connection', 'probe'])
  })
})
