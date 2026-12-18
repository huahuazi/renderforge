/**
 * 测试环境桩
 *
 * 本项目没有引入 jsdom —— provider / exportPack 只需要极少量 DOM 能力
 * （canvas、Image、a[download]），手写桩比拉一整个 jsdom 更快也更可控。
 *
 * 用法：
 *   const env = createTestEnv()
 *   beforeEach(() => env.install())
 *   afterEach(() => env.restore())
 */
import { EndpointError } from '../../provider'

/** 假 PNG dataURL（内容不重要，只看前缀与长度） */
export const FAKE_PNG_DATA_URL = 'data:image/png;base64,ZmFrZS1wbmctYnl0ZXM='

/** 真实 1×1 透明 PNG 的 base64，用来验证字节解码 */
export const PNG_1PX_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export const PNG_1PX_DATA_URL = `data:image/png;base64,${PNG_1PX_B64}`

/** 合法的 HTTP 图片地址，供 collectImages / 生图用例复用 */
export const SAMPLE_HTTP_IMAGE = 'https://cdn.example.com/out/1.png'

export interface ResponseLike {
  ok: boolean
  status: number
  text(): Promise<string>
  json(): Promise<unknown>
}

export type MockResponse = ResponseLike | ((url: string, init?: RequestInit) => ResponseLike | Promise<ResponseLike>)

export interface RecordedCall {
  url: string
  init: RequestInit
}

/** 造一个 fetch Response 形状的对象 */
export function mockResponse(status: number, payload: unknown = ''): ResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return typeof payload === 'string' ? payload : JSON.stringify(payload)
    },
    async json() {
      return payload
    },
  }
}

type AnyFetch = (input: unknown, init?: unknown) => Promise<Response>

export interface TestEnv {
  install(): void
  restore(): void
}

/**
 * 造一个测试环境：canvas / Image / document 桩 + 队列式 fetch。
 *
 * fetch 队列语义：队列里只剩一条时，后续所有请求都复用它
 * （方便写「全部返 400」这类用例）；多于一条时逐条出队。
 */
export function createTestEnv() {
  const calls: RecordedCall[] = []
  let queue: MockResponse[] = []
  let prevFetch: AnyFetch | undefined
  let prevDocument: unknown
  let prevImage: unknown

  const fakeCanvas = () => ({
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      fillRect: () => {},
      strokeRect: () => {},
      drawImage: () => {},
    }),
    toDataURL: () => FAKE_PNG_DATA_URL,
  })

  const fakeAnchor = () => ({ href: '', download: '', click: () => {}, remove: () => {} })

  const fetchStub = async (input: unknown, init?: unknown): Promise<Response> => {
    calls.push({ url: String(input), init: (init ?? {}) as RequestInit })
    const next = queue.length > 1 ? queue.shift() : queue[0]
    if (!next) throw new Error('mock fetch: 队列里没有待返回的响应')
    const res = typeof next === 'function' ? await next(String(input), init as RequestInit) : next
    return res as unknown as Response
  }

  return {
    calls,

    /** 设定后续请求依次拿到的响应；调用同时清空已记录请求 */
    queueResponses(items: MockResponse[]): void {
      calls.length = 0
      queue = items.slice()
    },

    /** 清空已记录请求与响应队列 */
    reset(): void {
      calls.length = 0
      queue = []
    },

    install(): void {
      prevFetch = globalThis.fetch as unknown as AnyFetch
      prevDocument = (globalThis as { document?: unknown }).document
      prevImage = (globalThis as { Image?: unknown }).Image

      ;(globalThis as { fetch: unknown }).fetch = fetchStub
      ;(globalThis as { document: unknown }).document = {
        createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : fakeAnchor()),
        body: { appendChild: () => {}, removeChild: () => {} },
      }
      ;(globalThis as { Image: unknown }).Image = class {
        width = 256
        height = 256
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_value: string) {
          queueMicrotask(() => this.onload?.())
        }
      }
    },

    restore(): void {
      if (prevFetch) (globalThis as { fetch: unknown }).fetch = prevFetch
      ;(globalThis as { document: unknown }).document = prevDocument
      ;(globalThis as { Image: unknown }).Image = prevImage
      calls.length = 0
      queue = []
    },
  }
}

/**
 * 断言「这个 Promise 会抛 EndpointError」，并把错误对象取出来。
 *
 * 直接写 `await p.catch((e) => e)` 会让返回值类型变成联合类型，
 * 后续访问 .status / .attempts 时被 TS 拒绝；这里顺手把类型收窄。
 */
export async function expectEndpointError<T>(promise: Promise<T>): Promise<EndpointError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof EndpointError) return error
    throw error
  }
  throw new Error('预期抛出 EndpointError，但调用成功返回了')
}

/** 读出 FormData 里所有字段名 */export function formKeys(body: unknown): string[] {
  if (!body || typeof (body as FormData).keys !== 'function') return []
  return [...(body as FormData).keys()]
}

/** 判断 FormData / JSON 字符串里是否混进了某个敏感串 */
export function bodyContains(body: unknown, needle: string): boolean {
  if (!needle) return false
  if (typeof body === 'string') return body.includes(needle)
  if (body && typeof (body as FormData).entries === 'function') {
    for (const [key, value] of (body as FormData).entries()) {
      if (key.includes(needle)) return true
      if (typeof value === 'string' && value.includes(needle)) return true
    }
  }
  return false
}
