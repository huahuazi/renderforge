import { useState, useEffect, useRef, useCallback } from 'react'
import {
  EndpointError,
  loadCachedCapabilityInfo,
  loadEndpoint,
  normalizeEndpoint,
  probeCapability,
  redact,
  resolveCapability,
  saveCachedCapability,
  clearCachedCapability,
  isEndpointReady,
  saveEndpoint,
  testConnection,
  type CachedCapability,
  type Capability,
  type EndpointConfig,
  type ProbeAttempt,
} from './provider'
export function useEndpoint() {
  const [endpoint, setEndpoint] = useState<EndpointConfig>(() => loadEndpoint())
  // 每次会话仍验证连通性；验证通过后可复用同端点、模型与凭据的近期探测。
  const [capability, setCapability] = useState<Capability>('UNKNOWN')
  const [capabilitySource, setCapabilitySource] = useState<'cached' | 'probed' | null>(null)
  const [cachedCapability, setCachedCapability] = useState<CachedCapability | null>(null)
  const [connectionVerified, setConnectionVerified] = useState(false)
  const endpointRequestId = useRef(0)
  const [probeDetail, setProbeDetail] = useState('')
  const [probeAttempts, setProbeAttempts] = useState<ProbeAttempt[]>([])
  const [testing, setTesting] = useState(false)
  const [probing, setProbing] = useState(false)
  const [testMessage, setTestMessage] = useState<string | null>(null)
  const [testError, setTestError] = useState<string | null>(null)
  useEffect(() => {
    saveEndpoint(endpoint)
  }, [endpoint])

  useEffect(() => {
    let active = true
    void loadCachedCapabilityInfo(endpoint).then((cached) => {
      if (active) setCachedCapability(cached)
    })
    return () => {
      active = false
    }
  }, [endpoint.apiKey, endpoint.baseUrl, endpoint.model])

  const handleEndpointChange = useCallback(
    (patch: Partial<EndpointConfig>) => {
      const next = normalizeEndpoint({ ...endpoint, ...patch })
      const norm = (s: string) => (s || '').trim().replace(/\/+$/, '')
      const credentialsChanged =
        norm(next.baseUrl) !== norm(endpoint.baseUrl) ||
        next.model.trim() !== endpoint.model.trim() ||
        next.apiKey.trim() !== endpoint.apiKey.trim()
      setEndpoint(next)
      if (credentialsChanged) {
        endpointRequestId.current += 1
        setTesting(false)
        setProbing(false)
        setConnectionVerified(false)
        setCapability('UNKNOWN')
        setCapabilitySource(null)
        setProbeDetail('')
        setProbeAttempts([])
        setTestMessage(null)
        setTestError(null)
      }
      // 指纹会严格区分 API Key；立即按新配置刷新可复用的记录。
    },
    [endpoint],
  )

  const handleClearKey = useCallback(() => {
    handleEndpointChange({ apiKey: '' })
  }, [handleEndpointChange])

  const handleTest = useCallback(async () => {
    const ready = isEndpointReady(endpoint)
    if (!ready.ok) {
      setTestError(`端点信息不完整：${ready.missing.join(' / ')}`)
      setConnectionVerified(false)
      setCapability('UNKNOWN')
      setCapabilitySource(null)
      return
    }
    const requestId = ++endpointRequestId.current
    setTesting(true)
    setConnectionVerified(false)
    setCapability('UNKNOWN')
    setCapabilitySource(null)
    setProbeDetail('')
    setProbeAttempts([])
    setTestMessage(null)
    setTestError(null)
    try {
      const result = await testConnection(endpoint)
      if (requestId !== endpointRequestId.current) return
      const cached = await loadCachedCapabilityInfo(endpoint)
      if (requestId !== endpointRequestId.current) return
      setConnectionVerified(true)
      setCachedCapability(cached)
      if (cached) {
        setCapability(cached.level)
        setCapabilitySource('cached')
        const checkedAt = new Date(cached.checkedAt).toLocaleString()
        setProbeDetail(`复用 ${checkedAt} 的能力探测结果；30 天内有效。`)
        setTestMessage(`${result.message} 已复用 ${cached.level} 能力结果，跳过图像接口探测。`)
      } else {
        setTestMessage(result.message)
      }
    } catch (e) {
      if (requestId !== endpointRequestId.current) return
      const raw = e instanceof Error ? e.message : String(e)
      setTestError(redact(raw, endpoint.apiKey))
    } finally {
      if (requestId === endpointRequestId.current) setTesting(false)
    }
  }, [endpoint])

  const handleProbe = useCallback(async () => {
    if (!connectionVerified) {
      setTestError('请先完成当前端点的连通性测试，再测试图像生成能力。')
      return
    }
    const requestId = ++endpointRequestId.current
    setProbing(true)
    setCapability('UNKNOWN')
    setCapabilitySource(null)
    // 用户主动重测时不保留旧结论；若重测失败，下次会话也不会静默复用旧等级。
    clearCachedCapability()
    setCachedCapability(null)
    setProbeDetail('')
    setTestError(null)
    try {
      const result = await probeCapability(endpoint)
      if (requestId !== endpointRequestId.current) return
      setCapability(result.level)
      setCapabilitySource(result.level === 'UNKNOWN' ? null : 'probed')
      const cached = await saveCachedCapability(endpoint, result.level)
      if (requestId !== endpointRequestId.current) return
      setCachedCapability(cached)
      setProbeDetail(result.detail)
      setProbeAttempts(result.attempts)
      if (result.reason === 'network') {
        setTestError('网络不可达：请检查 Base URL 与网络环境后重新测试')
      } else if (result.reason === 'capability') {
        setTestError('能力未确认：模型可能不支持图像输入，不能出图')
      }
    } catch (e) {
      if (requestId !== endpointRequestId.current) return
      const raw = e instanceof Error ? e.message : String(e)
      setCapability('UNKNOWN')
      setCapabilitySource(null)
      setProbeDetail('')
      setProbeAttempts(e instanceof EndpointError && e.attempts ? e.attempts : [])
      setTestError(redact(raw, endpoint.apiKey))
    } finally {
      if (requestId === endpointRequestId.current) setProbing(false)
    }
  }, [connectionVerified, endpoint])

  /**
   * 出图前自动补齐「连通性 + 能力等级」。
   *
   * 原来的门禁是：出图按钮要求 connectionVerified && capability !== 'UNKNOWN'，
   * 而这两个状态只能靠用户在端点页手动点两次按钮拿到。没点过 = 按钮永远灰的，
   * 用户根本走不到出图这一步。这里把同一条链路开放给生图流程直接 await：
   * 连通性失败或能力未确认都会抛出可读错误，成功则把结果同步回端点页的 UI 状态。
   *
   * 返回 Capability 而不是抛错，是为了让调用方在 UNKNOWN 时自己决定话术
   * （GeneratePanel 会提示去看探测明细）。
   */
  const ensureCapability = useCallback(
    async (signal?: AbortSignal): Promise<Capability> => {
      const requestId = ++endpointRequestId.current
      setTestMessage(null)
      setTestError(null)
      setProbeDetail('')
      setProbeAttempts([])
      setTesting(true)
      setProbing(false)
      try {
        const resolved = await resolveCapability(endpoint, {
          signal,
          onStage: (stage) => {
            if (requestId !== endpointRequestId.current) return
            setTesting(stage === 'connection')
            setProbing(stage === 'probe')
          },
        })
        if (requestId !== endpointRequestId.current) {
          throw new EndpointError('端点配置在检测过程中被修改，已中止本次出图')
        }
        setConnectionVerified(true)
        setCapability(resolved.level)
        setCapabilitySource(resolved.source)
        setProbeDetail(resolved.detail)
        setProbeAttempts(resolved.attempts)
        if (resolved.level === 'UNKNOWN') {
          setTestError('能力未确认：模型可能不支持图像输入，无法出图')
          return 'UNKNOWN'
        }
        setCachedCapability({ level: resolved.level, checkedAt: resolved.cachedAt ?? Date.now() })
        setTestMessage(
          `${resolved.connectionMessage} · ` +
            `${resolved.source === 'cached' ? '复用历史能力结果' : '已完成能力探测'}：${resolved.level}`,
        )
        return resolved.level
      } catch (e) {
        if (requestId === endpointRequestId.current) {
          setConnectionVerified(false)
          setCapability('UNKNOWN')
          setCapabilitySource(null)
          const raw = e instanceof Error ? e.message : String(e)
          setTestError(redact(raw, endpoint.apiKey))
        }
        throw e
      } finally {
        if (requestId === endpointRequestId.current) {
          setTesting(false)
          setProbing(false)
        }
      }
    },
    [endpoint],
  )

  return {
    ensureCapability,
    config: endpoint,
    onChange: handleEndpointChange,
    onClearKey: handleClearKey,
    onTest: handleTest,
    onProbe: handleProbe,
    testing,
    probing,
    connectionVerified,
    cachedCapability,
    testMessage,
    testError,
    capability,
    capabilitySource,
    probeDetail,
    probeAttempts,
  }
}
