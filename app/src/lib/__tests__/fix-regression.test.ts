/**
 * 修复回归（防止这轮修掉的问题再退回去）
 *
 * 每条用例都对应一个真实发生过的缺陷，注释里写明"退回去会怎样"，
 * 这样以后谁改坏了都能立刻看懂代价：
 *   R1 鉴权错误被折叠成「模型不支持图像输入」
 *   R2 网络不可达被说成「模型不支持图像输入」
 *   R3 聊天模型的无扩展名签名 CDN 链接全部丢失（L2 路径等于不可用）
 *   R4 修复 R3 时把普通网页链接误判成图片，UI 多出碎图卡
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  collectImages,
  EndpointError,
  extractLooseUrls,
  generateImages,
  normalizeEndpoint,
  probeCapability,
  type EndpointConfig,
  type GenerateImages,
} from '../provider'
import { createTestEnv, expectEndpointError, FAKE_PNG_DATA_URL, mockResponse } from './helpers/env'

const KEY = 'sk-abcdef1234f2a'
const env = createTestEnv()

function cfg(patch: Partial<EndpointConfig> = {}): EndpointConfig {
  return normalizeEndpoint({
    baseUrl: 'https://api.example.com/v1',
    apiKey: KEY,
    model: 'seedream-3.0',
    timeoutMs: 5000,
    ...patch,
  })
}

const IMAGES: GenerateImages = {
  beauty: FAKE_PNG_DATA_URL,
  depth: FAKE_PNG_DATA_URL,
  normal: FAKE_PNG_DATA_URL,
}

/** 取一段纯文本回复里被识别出的图片 */
const fromText = (text: string) => collectImages({ choices: [{ message: { content: text } }] })

beforeEach(() => {
  env.install()
  env.reset()
})

afterEach(() => {
  env.restore()
})

describe('R1. 第 2、3 次探测的 401 不能被折叠成 UNKNOWN', () => {
  it('400 → 401 → 401 时抛鉴权错误', async () => {
    env.queueResponses([
      mockResponse(400, 'mask unsupported'),
      mockResponse(401, 'invalid api key'),
      mockResponse(401, 'invalid api key'),
    ])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error).toBeInstanceOf(EndpointError)
    expect(error.status).toBe(401)
  })

  it('这种场景下错误文案指向鉴权，而不是模型能力', async () => {
    env.queueResponses([mockResponse(400, 'mask unsupported'), mockResponse(401, 'nope')])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error.message).toContain('鉴权失败')
    expect(error.message).not.toContain('模型名是否支持图像输入')
  })

  it('鉴权场景共发 3 次请求（前两次无法提前判定）', async () => {
    env.queueResponses([mockResponse(400, 'x'), mockResponse(401, 'y'), mockResponse(401, 'z')])
    await probeCapability(cfg()).catch(() => {})
    expect(env.calls).toHaveLength(3)
  })

  it('首次即 401 时快速失败，不做后面两次无用请求', async () => {
    env.queueResponses([mockResponse(401, 'bad key')])
    await probeCapability(cfg()).catch(() => {})
    expect(env.calls).toHaveLength(1)
  })

  it('全是 400 时仍回落 UNKNOWN，不能误报成鉴权问题', async () => {
    env.queueResponses([mockResponse(400, 'nope')])
    const result = await probeCapability(cfg())
    expect(result.level).toBe('UNKNOWN')
    expect(result.attempts).toHaveLength(3)
  })
})

describe('R2. 传输层全军覆没要单独报，不能说成能力问题', () => {
  // 定案：网络故障不抛错，而是返回 UNKNOWN + reason='network'。
  // 理由（工程师）：网络不通时无法确认能力，等级只能是 UNKNOWN；
  // 但必须用独立话术告诉用户是网络问题，不能暗示"模型不支持图像输入"。
  const networkDown = () => {
    env.queueResponses([
      () => {
        throw new TypeError('fetch failed')
      },
    ])
  }

  it('全网络异常时 reason 标为 network，而不是 capability', async () => {
    networkDown()
    const result = await probeCapability(cfg())
    expect(result.level).toBe('UNKNOWN')
    expect(result.reason).toBe('network')
  })

  it('网络故障的文案点明网络，而不是模型能力', async () => {
    networkDown()
    const result = await probeCapability(cfg())
    expect(result.detail).toContain('网络不可达')
    expect(result.detail).not.toContain('模型名是否支持图像输入')
  })

  it('网络故障时 attempts 全部是 status=null，等于「没到达服务端」的证据', async () => {
    networkDown()
    const result = await probeCapability(cfg())
    expect(result.attempts).toHaveLength(3)
    expect(result.attempts.every((a) => a.status === null)).toBe(true)
  })

  it('网络错误文案里的密钥已脱敏', async () => {
    env.queueResponses([
      () => {
        throw new TypeError(`fetch failed with ${KEY}`)
      },
    ])
    const result = await probeCapability(cfg())
    expect(result.detail).not.toContain(KEY)
  })

  it('一次网络异常 + 两次 400 时判为 capability（有请求到达服务端）', async () => {
    let round = 0
    env.queueResponses([
      () => {
        round += 1
        if (round === 1) throw new TypeError('tls fail')
        return mockResponse(400, 'nope')
      },
    ])
    const result = await probeCapability(cfg())
    expect(result.level).toBe('UNKNOWN')
    expect(result.reason).toBe('capability')
  })
})

describe('R3. 无扩展名的签名 CDN 链接必须能取到', () => {
  it('volces/ark 风格（markdown + Expires/Signature）', () => {
    expect(fromText('这里是结果：![out](https://ark-cdn.volces.com/20241120/3f8a2b1c?Expires=1732090000&Signature=abc)')).toHaveLength(1)
  })

  it('正文裸链接（Expires + Signature）', () => {
    expect(fromText('图好了 https://cdn.example.com/a/b/9f8e7d?Expires=1732090000&Signature=xyz 请查收')).toHaveLength(1)
  })

  it('S3 presigned（X-Amz-Signature，带扩展名）', () => {
    expect(fromText('https://bucket.s3.amazonaws.com/out/9f8e.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef')).toHaveLength(1)
  })

  it('S3 presigned（X-Amz-Signature，无扩展名）', () => {
    expect(fromText('https://bucket.s3.amazonaws.com/out/9f8e?X-Amz-Credential=abc&X-Amz-Signature=deadbeef')).toHaveLength(1)
  })

  it('HTML <img src> 标签', () => {
    expect(fromText('<img src="https://cdn.example.com/9f8e" width="512">')).toHaveLength(1)
  })

  it('带扩展名的老路径没有回归', () => {
    expect(fromText('![x](https://cdn.example.com/a.png)')).toHaveLength(1)
  })

  it('L2 端到端能把签名图交到结果里', async () => {
    env.queueResponses([
      mockResponse(200, {
        choices: [{ message: { content: '结果：![out](https://ark-cdn.volces.com/x/y?Expires=1&Signature=abc)' } }],
      }),
    ])
    const out = await generateImages(cfg(), 'L2', { prompt: 'p', images: IMAGES })
    expect(out).toHaveLength(1)
    expect(out[0].dataUrl).toContain('ark-cdn')
  })
})

describe('R4. 普通网页链接不能被误判成图片（修复 R3 时的副作用）', () => {
  it('帮助文档链接（带 token）不收集', () => {
    expect(fromText('详见 https://docs.example.com/guide?token=abc')).toEqual([])
  })

  it('普通链接（带 se）不收集', () => {
    expect(fromText('查看更多 https://portal.example.com/page?se=2')).toEqual([])
  })

  it('普通链接（带 image=1）不收集', () => {
    expect(fromText('https://example.com/report?image=1')).toEqual([])
  })

  it('路径里出现 render 的文档链接不收集', () => {
    expect(fromText('https://docs.example.com/render/intro')).toEqual([])
  })

  it('API 端点地址不收集', () => {
    expect(fromText('https://api.example.com/v1/images/generations')).toEqual([])
  })

  it('模型拒答 + 带 token 的文档链接时不产生幽灵结果卡', async () => {
    env.queueResponses([
      mockResponse(200, { choices: [{ message: { content: '抱歉，这次没有出图。帮助文档：https://docs.example.com/guide?token=abc' } }] }),
    ])
    const error = await expectEndpointError(generateImages(cfg(), 'L2', { prompt: 'p', images: IMAGES }))
    expect(error).toBeInstanceOf(EndpointError)
    expect(error.message).toContain('没有图片')
  })

  it('PDF / JS / JSON 这类明确不是图片的链接不收集', () => {
    expect(fromText('https://example.com/spec.pdf')).toEqual([])
    expect(fromText('https://cdn.example.com/app.js')).toEqual([])
    expect(fromText('https://cdn.example.com/data.json')).toEqual([])
  })
})

describe('R5. 去重与既有解析能力未回归', () => {
  it('同一 URL 多种写法只留一条', () => {
    expect(fromText('![a](https://x.example.com/a.png) 以及 https://x.example.com/a.png 再来一次')).toHaveLength(1)
  })

  it('data[].url 重复仍去重', () => {
    expect(collectImages({ data: [{ url: 'https://x.example.com/s?Signature=a' }, { url: 'https://x.example.com/s?Signature=a' }] })).toHaveLength(1)
  })

  it('data[].url 无扩展名时原样保留', () => {
    expect(collectImages({ data: [{ url: 'https://x.example.com/raw/9f8e' }] })[0]).toBe('https://x.example.com/raw/9f8e')
  })

  it('b64_json 仍转成 dataURL', () => {
    const [first] = collectImages({
      data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }],
    })
    expect(first.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('纯文本无图时返回空数组', () => {
    expect(collectImages({ choices: [{ message: { content: 'I cannot help with that.' } }] })).toEqual([])
  })

  it('短 b64 不被误认成图片', () => {
    expect(collectImages({ data: [{ b64_json: 'short' }] })).toEqual([])
  })

  it('URL 尾部的标点会被剥掉，不会带进结果', () => {
    const [url] = fromText('图在 https://cdn.example.com/a/b?Signature=xyz， 请查收')
    expect(url.endsWith('xyz')).toBe(true)
  })
})

describe('R8. 链接识别最终规则（按定稿表逐行锁死）', () => {
  const table: Array<[string, string, number]> = [
    ['?token=abc123', 'https://docs.example.com/help?token=abc123', 0],
    ['?se=2', 'https://example.com/page?se=2', 0],
    ['?image=1', 'https://example.com/x?image=1', 0],
    ['路径含 render', 'https://docs.example.com/render/intro', 0],
    ['volces 签名', 'https://ark-cdn.volces.com/a/b?Expires=1732090000&Signature=abc', 1],
    ['S3 签名', 'https://bucket.s3.amazonaws.com/o/x?X-Amz-Signature=deadbeef', 1],
    ['带图片扩展名 .jpg', 'https://cdn.example.com/a.jpg', 1],
    ['response-content-type 签名参数', 'https://cdn.example.com/dl?response-content-type=application%2Foctet-stream', 1],
  ]

  it.each(table)('%s → %i 条', (_label, url, expected) => {
    expect(fromText(`结果在这里 ${url} 以上`)).toHaveLength(expected)
  })

  it('<img src> 结构信号 → 1 条', () => {
    expect(fromText('<img src="https://cdn.example.com/9f8e" width="512">')).toHaveLength(1)
  })

  it('结构信号与签名信号并列：不同 path 时两种都收', () => {
    expect(fromText('![x](https://cdn.example.com/a.jpg) 另 https://cdn.example.com/b?Signature=q')).toHaveLength(2)
  })

  it('明确不是图片的静态资源一律拒收', () => {
    for (const url of [
      'https://cdn.example.com/app.js',
      'https://cdn.example.com/a.css',
      'https://cdn.example.com/d.json',
      'https://cdn.example.com/p.html',
    ]) {
      expect(fromText(`详见 ${url}`)).toHaveLength(0)
    }
  })

  it('句尾全角句号会被剥掉，URL 不带尾巴', () => {
    const [url] = fromText('图在 https://cdn.example.com/a/b?Signature=abc123。')
    expect(url).toBe('https://cdn.example.com/a/b?Signature=abc123')
  })
})

describe('R9. 取不到图时要把正文里的线索留给用户', () => {
  it('报错文案列出正文里的 URL，供人工手动确认', async () => {
    env.queueResponses([
      mockResponse(200, {
        choices: [{ message: { content: '抱歉，没有生成图片。详见 https://docs.example.com/guide' } }],
      }),
    ])
    const error = await expectEndpointError(generateImages(cfg(), 'L2', { prompt: 'p', images: IMAGES }))
    expect(error.message).toContain('没有图片')
    expect(error.message).toContain('https://docs.example.com/guide')
    expect(error.message).toContain('可手动打开确认')
  })

  it('extractLooseUrls 最多返回 3 条，且去重', () => {
    const text = [
      'https://a.example.com/1',
      'https://b.example.com/2',
      'https://a.example.com/1',
      'https://c.example.com/3',
      'https://d.example.com/4',
      'https://e.example.com/5',
    ].join('  ')
    const urls = extractLooseUrls(text)
    expect(urls).toHaveLength(3)
    expect(new Set(urls).size).toBe(3)
  })

  it('兜底列表不过图片白名单：文档链接也会被列出来', () => {
    expect(extractLooseUrls('详见 https://docs.example.com/help?token=abc')).toEqual([
      'https://docs.example.com/help?token=abc',
    ])
  })

  it('正文完全没有链接时不硬凑，走普通「没有图片」文案', async () => {
    env.queueResponses([mockResponse(200, { choices: [{ message: { content: 'I cannot help with that.' } }] })])
    const error = await expectEndpointError(generateImages(cfg(), 'L2', { prompt: 'p', images: IMAGES }))
    expect(error.message).toContain('没有图片')
    expect(error.message).not.toContain('可手动打开确认')
  })

  it('正文很长时文案不会把整段回复糊到界面上', async () => {
    const long = `${'很长的解释。'.repeat(200)} https://docs.example.com/tail`
    env.queueResponses([mockResponse(200, { choices: [{ message: { content: long } }] })])
    const error = await expectEndpointError(generateImages(cfg(), 'L2', { prompt: 'p', images: IMAGES }))
    expect(error.message.length).toBeLessThan(600)
  })

  it('错误文案里回显的密钥依然被脱敏', async () => {
    env.queueResponses([
      mockResponse(200, { choices: [{ message: { content: `failed with ${KEY}` } }] }),
    ])
    const error = await expectEndpointError(generateImages(cfg(), 'L2', { prompt: 'p', images: IMAGES }))
    expect(error.message).not.toContain(KEY)
  })
})

describe('R10. 同 path 去重（口径 v3：只有签名状态不一致才合并）', () => {
  const sign = (u: string) => u.includes('Signature') || u.includes('sig=')

  it('同 path 不同形态 → 1 条', () => {
    const found = fromText('![o](https://cdn.example.com/a.jpg) 另 https://cdn.example.com/a.jpg?Signature=q')
    expect(found).toHaveLength(1)
  })

  it('同 path 保留的是带强签名参数的那条（先无签名、后有签名）', () => {
    const [url] = fromText('![o](https://cdn.example.com/a.jpg) 另 https://cdn.example.com/a.jpg?Signature=q')
    expect(sign(url)).toBe(true)
    expect(url).toContain('Signature=q')
  })

  it('同 path 保留的是带强签名参数的那条（先有签名、后无签名）', () => {
    const [url] = fromText('https://cdn.example.com/a.jpg?Signature=q 另 ![o](https://cdn.example.com/a.jpg)')
    expect(sign(url)).toBe(true)
  })

  it('不同 path 各一条 → 2 条都保留', () => {
    expect(fromText('![o](https://cdn.example.com/a.jpg) 另 https://cdn.example.com/b.jpg?Signature=q')).toHaveLength(2)
  })

  it('同一 URL 出现 3 次 → 1 条', () => {
    expect(fromText('https://cdn.example.com/x.png https://cdn.example.com/x.png https://cdn.example.com/x.png')).toHaveLength(1)
  })

  it('同 path 两条都带强签名 → 不合并（不同签名视为不同鉴权对象，可能是不同图）', () => {
    expect(fromText('https://cdn.example.com/a.jpg?Signature=q1 另 https://cdn.example.com/a.jpg?Signature=q2')).toHaveLength(2)
  })

  it('同 path 两条都无签名但 query 不同 → 不合并（尺寸变体不能吃）', () => {
    expect(fromText('https://cdn.example.com/p/1.png?w=512 另 https://cdn.example.com/p/1.png?w=1024')).toHaveLength(2)
  })

  it('动态图片端点 ?id=1 / ?id=2 各自带签名 → 2 条都保留（这条曾静默丢图）', () => {
    const found = fromText(
      'https://cdn.example.com/image.php?id=1&Signature=a 另 https://cdn.example.com/image.php?id=2&Signature=b',
    )
    expect(found).toHaveLength(2)
    expect(found[0]).toContain('id=1')
    expect(found[1]).toContain('id=2')
  })

  it('不同 host 但 path 相同 → 不合并（key 含 host）', () => {
    expect(fromText('https://a.example.com/a.jpg 另 https://b.example.com/a.jpg?Signature=q')).toHaveLength(2)
  })

  it('缩略图与原图不同 path → 不合并（防止把 key 简化成只比文件名）', () => {
    const found = fromText('https://cdn.example.com/thumb/a.jpg 另 https://cdn.example.com/full/a.jpg?Signature=q')
    expect(found).toHaveLength(2)
  })

  it('dataURL 不参与 path 合并：三张不同 b64 必须都保留', () => {
    const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const found = collectImages({ data: [{ b64_json: b64 }, { b64_json: `${b64}A` }, { b64_json: `${b64}AA` }] })
    expect(found).toHaveLength(3)
  })

  it('data[].url 与正文链接同 path 时也会合并', () => {
    const found = collectImages({
      data: [{ url: 'https://cdn.example.com/p/1.png' }],
      choices: [{ message: { content: '另 https://cdn.example.com/p/1.png?Signature=q' } }],
    })
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('Signature=q')
  })
})

describe('R7. 鉴权失败时要把探测证据一起带出来', () => {
  it('鉴权失败的 EndpointError 上挂着 attempts（三次请求的完整记录）', async () => {
    env.queueResponses([mockResponse(400, 'mask unsupported'), mockResponse(401, 'invalid api key')])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error.attempts).toBeDefined()
    expect(error.attempts).toHaveLength(3)
  })

  it('attempts 里能看到是哪一次请求挂的（400 之后才是 401）', async () => {
    env.queueResponses([mockResponse(400, 'mask unsupported'), mockResponse(401, 'invalid api key')])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error.attempts?.[0].status).toBe(400)
    expect(error.attempts?.[1].status).toBe(401)
  })

  it('attempts 的 note 与 message 一样已脱敏', async () => {
    env.queueResponses([mockResponse(400, `mask unsupported ${KEY}`), mockResponse(401, `bad ${KEY}`)])
    const error = await expectEndpointError(probeCapability(cfg()))
    for (const attempt of error.attempts ?? []) expect(attempt.note).not.toContain(KEY)
    expect(error.message).not.toContain(KEY)
  })

  it('其它抛出点不带 attempts（保持可选字段，不破坏既有调用）', async () => {
    const error = await expectEndpointError(generateImages(normalizeEndpoint({}), 'L4', {
      prompt: 'p',
      images: IMAGES,
    }))
    expect(error.attempts).toBeUndefined()
  })

  it('attempts 是可选字段：直接构造的错误不带它也不崩', () => {
    const error = new EndpointError('some failure')
    expect(error.attempts).toBeUndefined()
    expect(error.status).toBeNull()
  })
})

describe('R6. 新增的错误文案仍然不泄漏密钥', () => {
  it('鉴权错误文案不含密钥', async () => {
    env.queueResponses([mockResponse(401, `invalid key ${KEY}`)])
    const error = await expectEndpointError(probeCapability(cfg()))
    expect(error.message).not.toContain(KEY)
  })

  it('生图失败文案不含密钥', async () => {
    env.queueResponses([mockResponse(500, `oops ${KEY}`)])
    const error = await expectEndpointError(generateImages(cfg(), 'L4', { prompt: 'p', images: IMAGES }))
    expect(error.message).not.toContain(KEY)
    expect(error.message).toContain('••••')
  })

  it('探测明细 note 也不含密钥', async () => {
    env.queueResponses([mockResponse(400, `bad ${KEY}`), mockResponse(400, `bad ${KEY}`)])
    const result = await probeCapability(cfg())
    for (const attempt of result.attempts) expect(attempt.note).not.toContain(KEY)
  })
})
