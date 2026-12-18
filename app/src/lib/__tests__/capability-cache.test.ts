import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CAPABILITY_CACHE_TTL_MS,
  clearCachedCapability,
  loadCachedCapabilityInfo,
  saveCachedCapability,
  type EndpointConfig,
} from '../provider'

const CACHE_KEY = 'renderforge.capability.v2'
const API_KEY = 'sk-test-secret-123456789'

class MemoryStorage {
  private readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

function config(patch: Partial<EndpointConfig> = {}): EndpointConfig {
  return {
    baseUrl: 'https://api.example.test/v1',
    apiKey: API_KEY,
    model: 'image-model',
    timeoutMs: 60_000,
    ...patch,
  }
}

describe('能力探测缓存', () => {
  let previousStorage: PropertyDescriptor | undefined
  let storage: MemoryStorage

  beforeEach(() => {
    previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    storage = new MemoryStorage()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('保存探测等级并按规范化后的端点复用，缓存不包含明文 API Key', async () => {
    const checkedAt = Date.now()
    await expect(saveCachedCapability(config(), 'L4')).resolves.toEqual({ level: 'L4', checkedAt })
    const raw = storage.getItem(CACHE_KEY)
    expect(raw).toBeTruthy()
    expect(raw).not.toContain(API_KEY)
    await expect(loadCachedCapabilityInfo(config({ baseUrl: 'https://api.example.test/v1/' })))
      .resolves.toEqual({ level: 'L4', checkedAt })
  })

  it('端点、模型或 API Key 不匹配时不复用结果', async () => {
    await saveCachedCapability(config(), 'L3')
    await expect(loadCachedCapabilityInfo(config({ apiKey: 'sk-different-key' }))).resolves.toBeNull()
    await expect(loadCachedCapabilityInfo(config({ model: 'another-model' }))).resolves.toBeNull()
    await expect(loadCachedCapabilityInfo(config({ baseUrl: 'https://other.example.test/v1' }))).resolves.toBeNull()
  })

  it('结果超过 30 天后过期并从缓存清除', async () => {
    await saveCachedCapability(config(), 'L2')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CAPABILITY_CACHE_TTL_MS + 1)
    await expect(loadCachedCapabilityInfo(config())).resolves.toBeNull()
    expect(storage.getItem(CACHE_KEY)).toBeNull()
  })

  it('UNKNOWN 不写入缓存，且可以手动清除已有结果', async () => {
    await expect(saveCachedCapability(config(), 'UNKNOWN')).resolves.toBeNull()
    expect(storage.getItem(CACHE_KEY)).toBeNull()
    await saveCachedCapability(config(), 'L4')
    clearCachedCapability()
    expect(storage.getItem(CACHE_KEY)).toBeNull()
  })
})
