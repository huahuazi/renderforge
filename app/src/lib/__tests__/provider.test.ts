/**
 * 端点配置 / 密钥安全 / 能力探测 / 生图路径（provider.ts）
 *
 * 全部走受控 fetch，不碰真实网络。DOM 用 helpers/env 里的最小桩。
 * 安全类断言（密钥不外泄）在这里是硬门禁：任何一条红了都算 P1。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  apiUrl,
  buildL2Request,
  buildPrompt,
  buildRenderPrompt,
  collectImages,
  DEFAULT_ENDPOINT,
  describeMaterial,
  EndpointError,
  generateImages,
  isEndpointReady,
  maskApiKey,
  normalizeEndpoint,
  probeCapability,
  redact,
  testConnection,
  type Capability,
  type EndpointConfig,
  type GenerateImages,
  DEFAULT_TEST_TIMEOUT_MS,
} from '../provider'
import {
  bodyContains,
  createTestEnv,
  expectEndpointError,
  FAKE_PNG_DATA_URL,
  formKeys,
  mockResponse,
  type RecordedCall,
} from './helpers/env'

const KEY = 'sk-abcdef1234f2a'
const SECRET = KEY

const env = createTestEnv()

function cfg(patch: Partial<EndpointConfig> = {}): EndpointConfig {
  return normalizeEndpoint({
    baseUrl: 'https://api.example.com/v1',
    apiKey: KEY,
    model: 'gpt-image-1',
    timeoutMs: 5000,
    ...patch,
  })
}

const IMAGES: GenerateImages = {
  beauty: FAKE_PNG_DATA_URL,
  depth: FAKE_PNG_DATA_URL,
  normal: FAKE_PNG_DATA_URL,
  albedo: FAKE_PNG_DATA_URL,
  mask: FAKE_PNG_DATA_URL,
}

const calls = (): RecordedCall[] => env.calls
const headersOf = (call: RecordedCall) => (call.init.headers ?? {}) as Record<string, string>
const bodyOf = (call: RecordedCall) => call.init.body as unknown

beforeEach(() => {
  env.install()
  env.reset()
})

afterEach(() => {
  env.restore()
})

/* ------------------------------------------------------------------ */

describe('C9. maskApiKey 只暴露尾 4 位', () => {
  it(`sk-abcdef1234f2a → ${maskApiKey(KEY)}，尾 4 位是唯一可见片段`, () => {
    const masked = maskApiKey(KEY)
    expect(masked).toBe('sk-••••4f2a')
    expect(masked.endsWith('4f2a')).toBe(true)
    expect(masked).not.toContain('abcdef')
    expect(masked).not.toContain('1234')
    expect(masked).not.toContain(KEY)
  })

  it('可见明文不超过 4 个字符', () => {
    const visible = maskApiKey(KEY).replace(/•/g, '').replace('sk-', '')
    expect(visible.length).toBeLessThanOrEqual(4)
  })

  it('9~12 位密钥也走尾 4 位分支', () => {
    expect(maskApiKey('sk-12345678')).toBe('sk-••••5678')
  })

  it('≤8 位的短密钥整段掩掉，不露任何明文', () => {
    expect(maskApiKey('abc')).toBe('••••')
    expect(maskApiKey('abcdefgh')).toBe('••••')
  })

  it('空值显示「未设置」', () => {
    expect(maskApiKey('')).toBe('未设置')
    expect(maskApiKey('   ')).toBe('未设置')
  })

  it('掩码前先 trim 掉空格', () => {
    expect(maskApiKey(`  ${KEY}  `)).toBe(maskApiKey(KEY))
  })
})

/**
 * `maskApiKey` 的全称性质（∀ 输入，而不是枚举几个样本）
 *
 * 存在理由：原来 6 条断言都是「具体 key → 具体期望」，只能证明「这 6 个 key 处理对了」。
 * 而掩码是**安全性质**——要证明的是「任何 key 都不会泄漏」，这只能靠全称断言。
 *
 * 写之前先过一遍边界（这条是踩过坑换来的）：
 *   长度：0 / 1 / 阈值 / 阈值+1 / 极长
 *   字符：空串 / 纯空白 / 含分隔符 / 含非 ASCII
 * 上一版就是因为「8 组样本里没有空串」而写错了边界：空串走的是 `未设置` 分支。
 */
describe('C9b. maskApiKey 全称性质（∀ 输入，安全性质只认全称）', () => {
  /**
   * 短 key 全遮阈值。
   * ⚠️ 这是 `provider.ts` 内部字面量的镜像（当前 8）。P4 将把阈值改成 12，
   * 届时**只改这一处**；不要把这个数字散进断言里（同一事实不能有两份记录）。
   */
  const FULL_HIDE_MAX = 8

  /**
   * 造一个「中段可辨识」的 key：首 3 位与尾 4 位都不会出现在中段，泄漏才可检测。
   * 两种前缀都取 3 个字符（`sk-` 与非 `sk-` 在实现里都只露 3 位），尾取 4 个字符，
   * 所以中段恒为 slice(3, -4)，且 length = 7 + midLength。
   */
  const makeKey = (midLength: number, prefix = 'abc'): string =>
    `${prefix}${'M'.repeat(midLength)}wxyz`

  it('空值与纯空白 → 未设置；0 < 长度 ≤ 阈值 → 整段掩掉且不露任何输入字符（Q1 + Q2）', () => {
    // Q1：空 / 纯空白（含制表符与换行）都走同一个分支
    for (const blank of ['', '   ', '\t', '\n\t  ']) {
      expect(maskApiKey(blank)).toBe('未设置')
    }

    // Q2：长度 1..阈值的所有长度都要零明文（覆盖边界 1 与边界=阈值）
    for (let length = 1; length <= FULL_HIDE_MAX; length++) {
      for (const raw of [`${'Q'.repeat(length)}`, `  ${'Q'.repeat(length)}  `]) {
        const masked = maskApiKey(raw)
        expect(masked).toBe('••••')
        expect(masked).not.toContain('Q')
      }
    }
  })

  it('长度 > 阈值 → 掩码里不出现 key 中段的任何字符（Q3，中段零泄漏）', () => {
    for (const prefix of ['abc', 'sk-']) {
      for (const midLength of [2, 3, 8, 20, 60]) {
        const key = makeKey(midLength, prefix)
        // 前提自检：样本长度确实超过阈值，且中段可辨识
        expect(key.length).toBeGreaterThan(FULL_HIDE_MAX)
        const middle = key.slice(3, key.length - 4)
        expect(middle).toBe('M'.repeat(midLength))

        const masked = maskApiKey(key)
        expect(masked).not.toContain(middle)      // 中段零泄漏
        expect(masked).not.toContain(key)         // 整串当然也不能出现
        expect(masked).toContain('wxyz')          // 尾 4 位仍在（设计如此）
      }
    }
  })
})

describe('C10. redact 脱敏', () => {
  it('把密钥替换成掩码', () => {
    expect(redact(`boom ${KEY} boom`, KEY)).toBe('boom •••• boom')
  })

  it('短于 4 位的密钥不动（避免误伤正常文本）', () => {
    expect(redact('abc', 'abc')).toBe('abc')
  })

  it('空密钥时原样返回', () => {
    expect(redact('text', '')).toBe('text')
  })
})

describe('C11. 端点未配置时抛明确错误', () => {
  it('空配置抛 EndpointError，而不是 undefined 解引用', async () => {
    const error = await generateImages(normalizeEndpoint({}), 'L4', { prompt: 'p', images: IMAGES }).catch(
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(EndpointError)
  })

  it('错误信息逐项列出缺什么', async () => {
    const error = await expectEndpointError(generateImages(normalizeEndpoint({}), 'L4', { prompt: 'p', images: IMAGES }))
    expect(error.message).toContain('尚未配置生图端点')
    expect(error.message).toContain('Base URL')
    expect(error.message).toContain('API Key')
    expect(error.message).toContain('模型名')
  })

  it('未配置时不发任何网络请求', async () => {
    await generateImages(normalizeEndpoint({}), 'L4', { prompt: 'p', images: IMAGES }).catch(() => {})
    expect(calls()).toHaveLength(0)
  })

  it('只缺模型名也会被拦下', async () => {
    const error = await expectEndpointError(generateImages(cfg({ model: '' }), 'L4', { prompt: 'p', images: IMAGES }))
    expect(error.message).toContain('模型名')
  })
})

describe('C12. UNKNOWN 拒绝生成，绝不降级硬走', () => {
  it('UNKNOWN 抛 EndpointError', async () => {
    const error = await generateImages(cfg(), 'UNKNOWN', { prompt: 'p', images: IMAGES }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(EndpointError)
  })

  it('错误信息指向能力未确认', async () => {
    const error = await expectEndpointError(generateImages(cfg(), 'UNKNOWN', { prompt: 'p', images: IMAGES }))
    expect(error.message).toContain('能力等级未确认')
  })

  it('UNKNOWN 时不发任何网络请求', async () => {
    await generateImages(cfg(), 'UNKNOWN', { prompt: 'p', images: IMAGES }).catch(() => {})
    expect(calls()).toHaveLength(0)
  })
})

describe('C13. Capability 里没有 L1', () => {
  it("类型层拒绝把 'L1' 赋给 Capability", () => {
    // @ts-expect-error L1 已被移除，不在联合类型里
    const invalid: Capability = 'L1'
    expect(invalid).toBe('L1')
  })

  it("与 'L1' 做比较会被 TS 判定为不可能（说明没有 L1 代码分支）", () => {
    const level: Capability = 'L4'
    // @ts-expect-error 两个类型没有交集，比较无意义
    expect(level === 'L1').toBe(false)
  })

  it('三条生产路径之外没有第四条', () => {
    const levels: Capability[] = ['L2', 'L3', 'L4', 'UNKNOWN']
    expect(levels).toHaveLength(4)
  })
})

describe('C14. 能力探测与故障区分', () => {
  it('images/edits 接受 image + mask → L4', async () => {
    env.queueResponses([mockResponse(200, { data: [{ b64_json: 'A'.repeat(64) }] })])
    const result = await probeCapability(cfg())
    expect(result.level).toBe('L4')
    expect(calls()).toHaveLength(1)
    expect(formKeys(bodyOf(calls()[0]))).toContain('mask')
    expect(calls()[0].url.endsWith('/v1/images/edits')).toBe(true)
  })

  it('mask 被拒、单图实际返回生成图片 → L3', async () => {
    env.queueResponses([mockResponse(400, 'mask unsupported'), mockResponse(200, { data: [{ b64_json: 'A'.repeat(64) }] })])
    const result = await probeCapability(cfg())
    expect(result.level).toBe('L3')
    expect(calls()).toHaveLength(2)
    expect(result.attempts[0].status).toBe(400)
  })

  it('edits 两条都挂、chat 多图通过 → L2', async () => {
    env.queueResponses([
      mockResponse(400, 'no mask'),
      mockResponse(400, 'no edits'),
      mockResponse(200, { choices: [{ message: { content: [{ type: 'image_url', image_url: { url: 'https://cdn.example.com/probe.png' } }] } }] }),
    ])
    const result = await probeCapability(cfg())
    expect(result.level).toBe('L2')
    expect(calls()).toHaveLength(3)
    const body = JSON.parse(bodyOf(calls()[2]) as string)
    const imageParts = body.messages[0].content.filter((c: { type: string }) => c.type === 'image_url')
    expect(imageParts).toHaveLength(3)
    expect(body.modalities).toContain('image')
    expect(body).not.toHaveProperty('max_tokens')
  })

  it('HTTP 200 但没有可识别图片不能判定为能力通过', async () => {
    env.queueResponses([
      mockResponse(200, { data: [] }),
      mockResponse(200, { data: [] }),
      mockResponse(200, { choices: [{ message: { content: '已完成' } }] }),
    ])
    const result = await probeCapability(cfg())
    expect(result.level).toBe('UNKNOWN')
    expect(result.attempts).toHaveLength(3)
    expect(result.attempts.every((attempt) => !attempt.ok)).toBe(true)
  })

  it('三条路径全是 400 → UNKNOWN，并说明不允许降级', async () => {
    env.queueResponses([mockResponse(400, 'nope')])
    const result = await probeCapability(cfg())
    expect(result.level).toBe('UNKNOWN')
    expect(result.detail).toContain('不允许降级硬走')
    expect(result.attempts).toHaveLength(3)
  })

  it('首次即 401 → 立刻抛鉴权错误，只发 1 次请求', async () => {
    env.queueResponses([mockResponse(401, { error: { message: `bad key ${KEY}` } })])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error).toBeInstanceOf(EndpointError)
    expect(error.status).toBe(401)
    expect(error.message).toContain('鉴权失败')
    expect(calls()).toHaveLength(1)
  })

  it('403 同样作为鉴权错误上抛', async () => {
    env.queueResponses([mockResponse(403, 'forbidden')])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error.status).toBe(403)
  })

  it('鉴权错误不会被折叠成「不支持」（错误文案里没有能力判断）', async () => {
    env.queueResponses([mockResponse(401, 'bad key')])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error.message).not.toContain('模型名是否支持图像输入')
  })

  it('探测抛错时信息里不含密钥', async () => {
    env.queueResponses([mockResponse(401, `invalid key ${KEY}`)])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error.message).not.toContain(SECRET)
  })
})

describe('D15. L2 / L3 / L4 三条路径的请求体', () => {
  it('L2 走 chat/completions，content = 1 段文本 + 3 张图', async () => {
    env.queueResponses([mockResponse(200, { choices: [{ message: { content: [{ type: 'image_url', image_url: { url: 'https://cdn.example.com/1.png' } }] } }] })])
    const out = await generateImages(cfg(), 'L2', { prompt: 'TEST-PROMPT', images: IMAGES })

    expect(calls()[0].url.endsWith('/v1/chat/completions')).toBe(true)
    expect(calls()[0].init.method).toBe('POST')
    expect(headersOf(calls()[0])['Content-Type']).toBe('application/json')

    const body = JSON.parse(bodyOf(calls()[0]) as string)
    expect(body.model).toBe('gpt-image-1')
    expect(body.messages[0].content).toHaveLength(4)
    expect(body.messages[0].content[0].type).toBe('text')
    expect(body.messages[0].content[0].text).toContain('TEST-PROMPT')
    expect(body.messages[0].content.slice(1).every((c: { type: string }) => c.type === 'image_url')).toBe(true)
    expect(body.modalities).toContain('image')
    expect(out).toHaveLength(1)
    expect(out[0].route).toContain('L2')
    expect(out[0].dataUrl).toBe('https://cdn.example.com/1.png')
  })

  it('L2 的提示词按图的实际顺序编号说明每张图是什么', async () => {
    env.queueResponses([mockResponse(200, { choices: [{ message: { content: [{ type: 'image_url', image_url: { url: 'https://cdn.example.com/1.png' } }] } }] })])
    await generateImages(cfg(), 'L2', { prompt: 'BASE', images: IMAGES })
    const text: string = JSON.parse(bodyOf(calls()[0]) as string).messages[0].content[0].text
    expect(text).toContain('以下 3 张参考图')
    expect(text).toContain('（1）')
    expect(text).toContain('（2）')
    expect(text).toContain('（3）')
    expect(text).toContain('深度图')
    expect(text).toContain('法线图')
  })

  it('L3 走 images/edits，三联图作为单张 image 提交且不带 mask', async () => {
    env.queueResponses([mockResponse(200, { data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }] })])
    const out = await generateImages(cfg(), 'L3', { prompt: 'TEST-PROMPT', images: IMAGES })

    expect(calls()[0].url.endsWith('/v1/images/edits')).toBe(true)
    const keys = formKeys(bodyOf(calls()[0]))
    expect(keys).toEqual(expect.arrayContaining(['model', 'prompt', 'image', 'n', 'size']))
    expect(keys).not.toContain('mask')
    expect(out[0].route).toContain('L3')
    expect(out[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('L3 的提示词说明三联图从左到右读', async () => {
    env.queueResponses([mockResponse(200, { data: [{ b64_json: 'A'.repeat(64) }] })])
    await generateImages(cfg(), 'L3', { prompt: 'TEST-PROMPT', images: IMAGES })
    const form = bodyOf(calls()[0]) as FormData
    expect(String(form.get('prompt'))).toMatch(/三联参考图/)
  })

  it('L4 即使有 PartMask 也只提交 Beauty 外观参考图', async () => {
    env.queueResponses([mockResponse(200, { data: [{ b64_json: 'A'.repeat(64) }] })])
    const out = await generateImages(cfg(), 'L4', { prompt: 'P', images: IMAGES })
    const keys = formKeys(bodyOf(calls()[0]))
    expect(keys).toContain('image')
    expect(keys).not.toContain('mask')
    expect(out[0].route).toContain('L4')
    expect(out[0].route).not.toContain('遮罩')
  })

  it('L4 参考图编辑不提交 API mask 字段', async () => {
    env.queueResponses([mockResponse(200, { data: [{ b64_json: 'A'.repeat(64) }] })])
    const out = await generateImages(cfg(), 'L4', { prompt: 'P', images: { beauty: FAKE_PNG_DATA_URL } })
    expect(formKeys(bodyOf(calls()[0]))).not.toContain('mask')
    expect(out[0].route).not.toContain('遮罩')
  })

  it('Authorization 头是密钥唯一出现的位置', async () => {
    env.queueResponses([mockResponse(200, { data: [{ b64_json: 'A'.repeat(64) }] })])
    await generateImages(cfg(), 'L4', { prompt: 'P', images: IMAGES })
    const call = calls()[0]
    expect(headersOf(call).Authorization).toBe(`Bearer ${KEY}`)
    expect(call.url).not.toContain(SECRET)
    expect(bodyContains(bodyOf(call), SECRET)).toBe(false)
  })
})

describe('D15b. 生图路径的入参与错误分支', () => {
  it('L2 缺少全部参考图时抛错', async () => {
    const error = await expectEndpointError(generateImages(cfg(), 'L2', { prompt: 'p', images: {} }))
    expect(error.message).toContain('缺少 beauty/depth/normal')
  })

  it('L3 只有两张通道时抛错（不拿两张硬拼）', async () => {
    const error = await expectEndpointError(generateImages(cfg(), 'L3', {
      prompt: 'p',
      images: { depth: FAKE_PNG_DATA_URL, normal: FAKE_PNG_DATA_URL },
    }))
    expect(error.message).toContain('缺少 depth/normal/albedo')
  })

  it('L4 缺 beauty 时抛错', async () => {
    const error = await expectEndpointError(generateImages(cfg(), 'L4', { prompt: 'p', images: {} }))
    expect(error.message).toContain('缺少 beauty')
  })

  it('HTTP 4xx 抛 EndpointError 并带上状态码', async () => {
    env.queueResponses([mockResponse(400, `bad request key=${KEY}`)])
    const error = await expectEndpointError(generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES }))
    expect(error).toBeInstanceOf(EndpointError)
    expect(error.status).toBe(400)
  })

  it('服务端把密钥回显在报错里时会被脱敏', async () => {
    env.queueResponses([mockResponse(400, `bad request key=${KEY}`)])
    const error = await expectEndpointError(generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES }))
    expect(error.message).not.toContain(SECRET)
    expect(error.message).toContain('••••')
  })

  it('返回空 data[] 时抛错', async () => {
    env.queueResponses([mockResponse(200, { data: [] })])
    const error = await expectEndpointError(generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES }))
    expect(error.message).toContain('未返回任何图片')
  })

  it('L2 只回文本时抛错并带回文本内容', async () => {
    env.queueResponses([mockResponse(200, { choices: [{ message: { content: 'I cannot generate images.' } }] })])
    const error = await expectEndpointError(generateImages(cfg(), 'L2', { prompt: 'p', images: IMAGES }))
    expect(error.message).toContain('没有图片')
    expect(error.message).toContain('cannot generate')
  })
})

describe('D15c. buildL2Request：编号必须跟着实际传入的图走', () => {
  const url = (tag: string) => `data:image/png;base64,${tag}`

  it('beauty / depth / normal 齐全时给 3 张图、编号 1-2-3', () => {
    const { refs, prompt } = buildL2Request({ beauty: url('b'), depth: url('d'), normal: url('n') }, 'BASE')
    expect(refs).toEqual([url('b'), url('d'), url('n')])
    expect(prompt).toContain('以下 3 张参考图')
    expect(prompt).toContain('（1）')
    expect(prompt).toContain('（3）')
  })

  it('只有 beauty 时只说 1 张图，不能声称跟了深度图', () => {
    const { refs, prompt } = buildL2Request({ beauty: url('b') }, 'BASE')
    expect(refs).toEqual([url('b')])
    expect(prompt).toContain('提供 1 张参考图')
    expect(prompt).not.toContain('深度图')
    expect(prompt).not.toContain('（2）')
  })

  it('beauty 缺失时第 1 张是深度图 —— 编号跟着 refs 走，不会错位成成品图', () => {
    const { refs, prompt } = buildL2Request({ depth: url('d'), normal: url('n') }, 'BASE')
    expect(refs).toEqual([url('d'), url('n')])
    expect(prompt).toContain('以下 2 张参考图')
    expect(prompt).toContain('（1）深度图')
    expect(prompt).toContain('（2）视空间法线图')
    expect(prompt).not.toContain('产品渲染成品图')
  })

  it('一张参考图都没有时只回原始提示词', () => {
    const { refs, prompt } = buildL2Request({}, 'BASE')
    expect(refs).toEqual([])
    expect(prompt).toBe('BASE')
  })

  it('只有 depth 时结尾只提 depth，不能提没传的 normal', () => {
    const { prompt } = buildL2Request({ beauty: url('b'), depth: url('d') }, 'BASE')
    expect(prompt).toContain('与深度图保持一致')
    expect(prompt).not.toContain('法线图')
  })

  it('只有 normal 时结尾只提 normal，不能提没传的 depth', () => {
    const { prompt } = buildL2Request({ beauty: url('b'), normal: url('n') }, 'BASE')
    expect(prompt).toContain('与法线图保持一致')
    expect(prompt).not.toContain('深度图')
  })

  it('depth 与 normal 都在时结尾两个都提', () => {
    const { prompt } = buildL2Request({ beauty: url('b'), depth: url('d'), normal: url('n') }, 'BASE')
    expect(prompt).toContain('与深度图和法线图保持一致')
  })

  it('没有几何参考图时结尾改成保持参考图形态', () => {
    const { prompt } = buildL2Request({ beauty: url('b') }, 'BASE')
    expect(prompt).toContain('与参考图完全一致')
    expect(prompt).not.toContain('深度图')
    expect(prompt).not.toContain('normal')
  })
})

describe('D16. collectImages 三种返回形态', () => {
  const B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

  it('data[].b64_json → dataURL', () => {
    const [first] = collectImages({ data: [{ b64_json: B64 }] })
    expect(first.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('data[].url → 原样返回', () => {
    expect(collectImages({ data: [{ url: 'https://x.example.com/a/b.png' }] })).toEqual(['https://x.example.com/a/b.png'])
  })

  it('深层嵌套的 url 也能挖出来', () => {
    expect(collectImages({ output: [{ image: { url: 'https://x.example.com/c.png' } }] })).toHaveLength(1)
  })

  it('markdown 图片链接', () => {
    const found = collectImages({ choices: [{ message: { content: 'here: ![img](https://x.example.com/d.jpg)' } }] })
    expect(found[0]).toContain('d.jpg')
  })

  it('content 分段数组里的 image_url', () => {
    const found = collectImages({
      choices: [{ message: { content: [{ type: 'image_url', image_url: { url: 'https://x.example.com/e.webp' } }] } }],
    })
    expect(found).toHaveLength(1)
  })

  it('正文内联 dataURL', () => {
    const found = collectImages({ choices: [{ message: { content: `inline ${FAKE_PNG_DATA_URL} end` } }] })
    expect(found[0].startsWith('data:image/png')).toBe(true)
  })

  it('重复图片去重', () => {
    expect(collectImages({ data: [{ url: 'https://x.example.com/same.png' }, { url: 'https://x.example.com/same.png' }] })).toHaveLength(1)
  })

  it('无图响应返回空数组', () => {
    expect(collectImages({ text: 'no image here, just words' })).toEqual([])
  })

  it('过短的 b64 不被误认成图片', () => {
    expect(collectImages({ data: [{ b64_json: 'short' }] })).toEqual([])
  })

  it('无扩展名的签名 CDN 链接（markdown 里）能被取到', () => {
    const found = collectImages({ choices: [{ message: { content: '![i](https://cdn.example.com/signed?X-Amz-Signature=abc)' } }] })
    expect(found).toHaveLength(1)
  })
})

describe('C 补充. apiUrl / normalizeEndpoint / testConnection', () => {
  it('baseUrl 带 /v1 时不重复拼接', () => {
    expect(apiUrl('https://a.com/v1', '/v1/images/edits')).toBe('https://a.com/v1/images/edits')
  })

  it('baseUrl 不带 /v1 时自动补上', () => {
    expect(apiUrl('https://a.com', '/v1/images/edits')).toBe('https://a.com/v1/images/edits')
  })

  it('baseUrl 尾部斜杠被吃掉', () => {
    expect(apiUrl('https://a.com/v1/', '/v1/models')).toBe('https://a.com/v1/models')
  })

  it('超时小于 1000 时回落到默认值', () => {
    expect(normalizeEndpoint({ timeoutMs: 10 }).timeoutMs).toBe(DEFAULT_ENDPOINT.timeoutMs)
  })

  it('超时上限夹到 600000', () => {
    expect(normalizeEndpoint({ timeoutMs: 9e9 }).timeoutMs).toBe(600000)
  })

  it('字段首尾空格被 trim', () => {
    const normalized = normalizeEndpoint({ baseUrl: ' x ', apiKey: ' k ', model: ' m ' })
    expect(normalized.baseUrl).toBe('x')
    expect(normalized.apiKey).toBe('k')
    expect(normalized.model).toBe('m')
  })

  it('isEndpointReady 空配置列出三项缺失', () => {
    expect(isEndpointReady(normalizeEndpoint({})).missing).toHaveLength(3)
  })

  it('testConnection 能解析模型列表', async () => {
    env.queueResponses([mockResponse(200, { data: [{ id: 'gpt-image-1' }, { id: 'dall-e-3' }] })])
    const result = await testConnection(cfg())
    expect(result.ok).toBe(true)
    expect(result.models).toEqual(['gpt-image-1', 'dall-e-3'])
    expect(calls()[0].url.endsWith('/v1/models')).toBe(true)
  })

  it('testConnection 用固定的 10s 超时（与生图超时解耦）', () => {
    expect(DEFAULT_TEST_TIMEOUT_MS).toBe(10000)
  })

  it('testConnection 401 抛错并带状态码', async () => {
    env.queueResponses([mockResponse(401, { error: { message: `bad key ${KEY}` } })])
    const error = await expectEndpointError(testConnection(cfg()))
    expect(error.status).toBe(401)
    expect(error.message).not.toContain(SECRET)
  })
})

describe('附. 提示词与材质描述', () => {
  it('抛光金属被描述成镜面金属', () => {
    expect(describeMaterial({ color: '#cccccc', roughness: 0.1, metalness: 0.9 })).toContain('镜面抛光金属')
  })

  it('非法颜色值不崩', () => {
    expect(typeof describeMaterial({ color: 'zzz', roughness: 0.5, metalness: 0 })).toBe('string')
  })

  it('材质描述被注入固定提示词骨架', () => {
    expect(buildPrompt('暖香槟色拉丝金属')).toContain('暖香槟色拉丝金属')
  })

  it('空描述有兜底文案', () => {
    expect(buildPrompt('')).toContain('拉丝金属')
  })

  it('提示词骨架是中文，不含整段英文', () => {
    const p = buildPrompt('棕色拉丝金属')
    expect(p).toContain('产品商业摄影')
    expect(p).toContain('纯白无缝背景')
    expect(p).not.toMatch(/product photography/i)
  })

  it('白底/场景提示词都保留着色对象与 CAD 几何', () => {
    const white = buildRenderPrompt('红色哑光塑料', 'white-background', '', '已选面 · 2 个 CAD 面')
    const scene = buildRenderPrompt('红色哑光塑料', 'scene', '深色展台，左侧柔光', '已选实体 · 壳体')
    expect(white).toContain('纯白无缝背景')
    expect(white).toContain('严格保持参考模型的几何结构')
    expect(white).toContain('已选面 · 2 个 CAD 面')
    expect(scene).toContain('深色展台，左侧柔光')
    expect(scene).toContain('红色哑光塑料')
    expect(scene).toContain('已选实体 · 壳体')
    expect(scene).toContain('不增删、遮挡、重设计或扭曲结构')
  })

  it('场景图不锁定 CAD 视口角度，按真实使用场景自由取景', () => {
    const scene = buildRenderPrompt('红色哑光塑料', 'scene', '深色展台')
    // 「沿用参考图当前视角和主体构图」会把场景图压成视口截图换背景，已移除
    expect(scene).not.toContain('沿用参考图当前视角')
    expect(scene).toContain('机位')
    expect(scene).toContain('不必照搬参考图的三维展示角度')
    // 放开角度但不能放开形体
    expect(scene).toContain('产品形体、比例与细节不得改变')
  })

  it('未填写场景描述时采用简洁的默认产品展示空间', () => {
    expect(buildRenderPrompt('金属', 'scene')).toContain('现代工业设计展示空间')
  })
})
