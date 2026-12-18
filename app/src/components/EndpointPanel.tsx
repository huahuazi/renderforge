import { useEffect, useState } from 'react'
import {
  DEFAULT_TEST_TIMEOUT_MS,
  maskApiKey,
  type CachedCapability,
  type Capability,
  type EndpointConfig,
  type ProbeAttempt,
  isEndpointReady,
} from '../lib/provider'

interface Props {
  config: EndpointConfig
  onChange: (patch: Partial<EndpointConfig>) => void
  onClearKey: () => void
  onTest: () => void
  onProbe: () => void
  testing: boolean
  probing: boolean
  connectionVerified: boolean
  cachedCapability: CachedCapability | null
  testMessage: string | null
  testError: string | null
  capability: Capability
  capabilitySource: 'cached' | 'probed' | null
  probeDetail: string
  probeAttempts: ProbeAttempt[]
}

const LEVEL_TEXT: Record<Capability, string> = {
  L2: 'L2 · 对话多图',
  L3: 'L3 · 单图重绘',
  L4: 'L4 · 参考图编辑',
  UNKNOWN: '未确认',
}

export default function EndpointPanel(props: Props) {
  const {
    config, onChange, onClearKey, onTest, onProbe,
    testing, probing, connectionVerified, cachedCapability, testMessage, testError,
    capability, capabilitySource, probeDetail, probeAttempts,
  } = props

  // 草稿态：输入框永远不显示真实 key，留空 = 不修改
  const [keyDraft, setKeyDraft] = useState('')
  const [timeoutDraft, setTimeoutDraft] = useState(String(config.timeoutMs))

  useEffect(() => {
    setTimeoutDraft(String(config.timeoutMs))
  }, [config.timeoutMs])

  const commitKey = () => {
    const v = keyDraft.trim()
    if (!v) return
    onChange({ apiKey: v })
    setKeyDraft('')
  }

  const commitTimeout = () => {
    const n = Number(timeoutDraft)
    if (!Number.isFinite(n) || n < 1000) {
      setTimeoutDraft(String(config.timeoutMs))
      return
    }
    onChange({ timeoutMs: Math.min(Math.round(n), 600000) })
  }

  const busy = testing || probing
  const endpointReady = isEndpointReady(config).ok

  return (
    <div>
      <div className="sec">
        <div className="sec-title">OpenAI 兼容端点</div>
        <ol className="endpoint-steps" aria-label="端点配置与测试步骤">
          <li className={endpointReady ? 'done' : 'active'}><span>1</span>填写端点与密钥</li>
          <li className={connectionVerified ? 'done' : endpointReady ? 'active' : ''}><span>2</span>测试连通性</li>
          <li className={capability !== 'UNKNOWN' ? 'done' : connectionVerified ? 'active' : ''}><span>3</span>测试图像生成</li>
        </ol>

        <div className="field">
          <label>Base URL</label>
          <input
            className="input"
            type="text"
            spellCheck={false}
            placeholder="https://api.example.com/v1"
            value={config.baseUrl}
            onChange={(e) => onChange({ baseUrl: e.target.value })}
          />
          <div className="field-note">
            带不带 /v1 都行，内部会拼成 <code>/v1/images/edits</code> 与{' '}
            <code>/v1/chat/completions</code>。
          </div>
        </div>

        <div className="field">
          <label>API Key</label>
          <div className="inline-row">
            <input
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={config.apiKey ? maskApiKey(config.apiKey) : 'sk-...'}
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              onBlur={commitKey}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitKey()
              }}
            />
            <button className="btn" onClick={onClearKey} title="清除本机保存的 Key">
              清除
            </button>
          </div>
          <div className="field-note">
            当前：<span className="mono">{maskApiKey(config.apiKey)}</span> · 输入框留空表示不修改。
            Key 只存在本机 localStorage，不会出现在日志、错误信息或 URL 里。
          </div>
        </div>

        <div className="field">
          <label>模型名</label>
          <input
            className="input"
            type="text"
            spellCheck={false}
            placeholder="gpt-image-1 / gemini-2.5-flash-image / seedream-3.0"
            value={config.model}
            onChange={(e) => onChange({ model: e.target.value })}
          />
        </div>

        <div className="field">
          <label>超时（毫秒）</label>
          <input
            className="input"
            type="number"
            min={1000}
            max={600000}
            step={1000}
            value={timeoutDraft}
            onChange={(e) => setTimeoutDraft(e.target.value)}
            onBlur={commitTimeout}
          />
          <div className="field-note">连通性测试固定 {DEFAULT_TEST_TIMEOUT_MS / 1000}s，与这里的生图超时无关。</div>
        </div>

        <div className="ch-actions">
          <button className="btn" onClick={onTest} disabled={busy || !endpointReady}>
            {testing ? '测试中…' : '2 · 测试连通性'}
          </button>
          <button className="btn primary" onClick={onProbe} disabled={busy || !connectionVerified}>
            {probing ? '测试中…' : capability !== 'UNKNOWN' ? '3 · 重新测试生成能力' : '3 · 测试生成能力'}
          </button>
        </div>

        <div className="field-note probe-cost-note">生成能力探测会实际调用图像接口，最多尝试 3 次，服务商可能按调用计费。30 天内的匹配结果会在连通性通过后自动复用；可随时手动重新测试。</div>

        {testMessage && (
          <div className="notice ok">
            <span className="notice-dot" />
            {testMessage}
          </div>
        )}
        {testError && (
          <div className="notice bad">
            <span className="notice-dot" />
            {testError}
          </div>
        )}
      </div>

      <div className="sec" style={{ borderBottom: 'none' }}>
        <div className="sec-title">能力等级</div>
        <div className="cap-row">
          <span className={`cap-badge${capability === 'UNKNOWN' ? ' unknown' : ' known'}`}>
            {LEVEL_TEXT[capability]}
          </span>
          <span className="cap-hint">
            {capability === 'UNKNOWN'
              ? '未确认前不允许降级硬走'
              : capabilitySource === 'cached'
                ? '复用有效历史探测'
                : capabilitySource === 'probed'
                  ? '本次已完成探测'
                  : '已确认可用路径'}
          </span>
        </div>
        {probeDetail && <div className="hint">{probeDetail}</div>}
        {capabilitySource === 'cached' && cachedCapability && (
          <div className="notice ok cached-capability">
            <span className="notice-dot" />
            <span>已复用历史探测：{cachedCapability.level} · {new Date(cachedCapability.checkedAt).toLocaleString()}。30 天内有效；如端点权限有变化，可手动重新测试。</span>
          </div>
        )}
        {capability === 'UNKNOWN' && cachedCapability && (
          <div className="notice warn cached-capability">
            <span className="notice-dot" />
            <span>可复用的历史探测：{cachedCapability.level} · {new Date(cachedCapability.checkedAt).toLocaleString()}。完成连通性测试后将自动复用，无需再次调用图像接口。</span>
          </div>
        )}
        <div className="field-note" style={{ marginTop: 8 }}>
          L1（extra_body 传 depth/normal 等结构条件）暂不做自动探测：各网关对未知字段有的静默丢弃、
          有的直接报错，无法可靠判定，故不提供该路径。
        </div>
        <div className="field-note" style={{ marginTop: 8 }}>
          PartMask 是系统内部的部件编号色图，不是图像编辑接口使用的透明区域遮罩。出图会使用 Beauty 外观图或几何参考图，不会把 PartMask 当作 API mask 发送。
        </div>

        {probeAttempts.length > 0 && (
          <details className="attempts">
            <summary>探测明细（{probeAttempts.length} 次请求）</summary>
            <ul>
              {probeAttempts.map((a, i) => (
                <li key={`${a.path}-${i}`} className={a.ok ? 'ok' : 'bad'}>
                  <span className="mono">{a.path}</span>
                  <span className="attempt-status">
                    {a.status == null ? 'ERR' : a.status}
                  </span>
                  <span className="attempt-note">{a.note}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  )
}
