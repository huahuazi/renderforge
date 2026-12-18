import { useEffect, useMemo, useState } from 'react'
import {
  Camera,
  ChevronRight,
  Download,
  Images,
  Package,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react'
import { type Workspace } from '../lib/workspace'
import { type Ai, lights, type Shot } from '../lib/studio'
import { RESOLUTIONS, isEndpointReady } from '../lib/provider'
import { makeJobs, modes, apiRefs, promptFor, presets, sceneOf, autoSceneAngles, sceneAngleShots } from '../lib/renderJobs'
import { CheckList, Icon, Seg } from './Controls'
import { dimensions, download, zipImages, containedPixel, loadImage, canvas } from '../lib/imaging'
export default function GeneratePanel({ s }: { s: Workspace }) {
  const { p, f, shots, kind, setKind, endpoint, open, update, run, busy, jobs } = s,
    a = p.ai,
    ai = kind === 'ai',
    ready = isEndpointReady(endpoint.config).ok
  const valid = (saved: string[] | undefined, choices: { id: string }[], fallback = 'now') => {
    const ids = saved?.filter((id) => choices.some((t) => t.id === id))
    return ids && (!saved?.length || ids.length) ? ids : [fallback]
  }
  const variants = valid(p.batch?.variants, [{ id: 'now' }, ...p.variants]),
    angles = valid(p.batch?.angles, [{ id: 'now' }, ...shots]),
    scenes = valid(p.batch?.scenes, presets(a), sceneOf(a).id),
    lamps = valid(p.batch?.lamps, [{ id: 'now' }, ...lights.map((_, i) => ({ id: String(i) }))])
  const batch = { variants, angles, scenes, lamps }
  const setVariants = (variants: string[]) => update({ batch: { ...batch, variants } }),
    setAngles = (angles: string[]) => update({ batch: { ...batch, angles } }),
    setScenes = (scenes: string[]) => update({ batch: { ...batch, scenes } }),
    setLamps = (lamps: string[]) => update({ batch: { ...batch, lamps } })
  const [agreed, agree] = useState(false),
    [dom, setDom] = useState('')
  const set = (patch: Partial<Ai>) => update({ ai: { ...a, ...patch } })
  const allShots: Shot[] = [{ id: 'now', label: f.view, camera: f.camera }, ...shots]
  const list = makeJobs(
    p,
    kind,
    variants,
    allShots.filter((t) => angles.includes(t.id)),
    ai ? scenes : [''],
    ai ? [f.light] : lamps.map((t) => (t === 'now' ? f.light : lights[+t])),
  )
  const total = list.length,
    success = jobs.filter((t) => t.state === '完成'),
    failed = jobs.filter((t) => t.state === '失败' || t.state === '已取消')
  const urls = success.flatMap((t) => p.results.filter((r) => t.ids?.includes(r.id)))
  useEffect(() => {
    agree(false)
  }, [kind, p.batch, p.ai, p.output, endpoint.config, busy])
  const can = !busy && (!ai || (ready && agreed && (a.mode !== 'part' || !!s.picked.length)))
  const modeKeys = (Object.keys(modes) as Ai['mode'][]).filter((k) =>
    a.style === 'scene' ? k !== 'enhance' && k !== 'shadow' : true,
  )
  const autoAngles = autoSceneAngles(p, kind),
    sceneAngles = (autoAngles && scenes[0] && sceneAngleShots(p, scenes[0])) || []
  useEffect(() => {
    if (!busy && a.style === 'scene' && (a.mode === 'enhance' || a.mode === 'shadow'))
      set({ mode: 'creative' })
  }, [busy, a.style, a.mode])
  useEffect(() => {
    if (!busy && ai)
      try {
        setDom(s.stage.current?.dominant() || '')
      } catch {}
  }, [ai, !!busy])
  const prompt = useMemo(
    () => promptFor({ ...a, override: '' }, f, s.parts, s.picked, dom),
    [a, f, s.parts, s.picked, dom],
  )
  function chooseScenes(ids: string[]) {
    setScenes(ids)
    set({ [a.style === 'scene' ? 'scene' : 'white']: ids[0] || '' })
  }
  return (
    <div className="two">
      <fieldset disabled={!!busy} className="formCol">
        <Seg
          items={[
            <>
              <Camera />
              本地渲染
            </>,
            <>
              <Sparkles />
              AI 出图
            </>,
          ]}
          active={+ai}
          change={(n) => setKind(n ? 'ai' : 'local')}
        />
        <h4>配色方案</h4>
        <CheckList
          list={[{ id: 'now', label: '当前配色' }, ...p.variants.map((t) => ({ id: t.id, label: t.name }))]}
          selected={variants}
          change={setVariants}
        />
        <h4>
          拍摄机位{' '}
          {autoAngles ? (
            <small className="muted">场景自动适配 · 每场景 {sceneAngles.length || 3} 个角度</small>
          ) : (
            <button className="link" onClick={() => setAngles(shots.slice(0, 6).map((t) => t.id))}>
              选前 6 个
            </button>
          )}
        </h4>
        {autoAngles ? (
          <p>
            已按所选场景自动适配机位（主视 / 侧前 / 高位等角度随场景变化），每个角度都会用对应的 3D
            参考图重新生成，不再沿用 CAD 视口的原始摆放角度。
          </p>
        ) : (
          <CheckList
            list={allShots.map((t) => ({ ...t, label: t.id === 'now' ? '当前机位' : t.label }))}
            selected={angles}
            change={setAngles}
          />
        )}
        {ai && a.style === 'scene' && a.mode !== 'part' && (
          <label className="check">
            <input
              type="checkbox"
              checked={a.sceneAngles !== false}
              onChange={(e) => set({ sceneAngles: e.target.checked })}
            />
            场景自动多角度（关闭后改用手动机位）
          </label>
        )}
        {!ai ? (
          <>
            <h4>灯光与背景</h4>
            <CheckList
              list={[
                { id: 'now', label: '当前摄影设置' },
                ...lights.map((t, i) => ({ id: String(i), label: t.name })),
              ]}
              selected={lamps}
              change={setLamps}
            />
            <p>在本机逐张渲染，使用交付中心的画幅、背景与品牌设置。无需配置端点。</p>
          </>
        ) : (
          <>
            <h4>生成模式</h4>
            <select
              aria-label="生成模式"
              value={a.mode}
              onChange={(e) => set({ mode: e.target.value as Ai['mode'] })}
            >
              {modeKeys.map((k) => (
                <option key={k} value={k}>
                  {modes[k][0]} · {modes[k][1]}
                </option>
              ))}
            </select>
            {a.mode === 'part' && (
              <p className="warning">
                {s.picked.length
                  ? `按 ${new Set(s.picked.map((t) => t.partId)).size} 个所选部件的可见轮廓重绘（点线面按所属部件）。`
                  : '请返回工作台选择要重绘的部件。'}
              </p>
            )}
            {a.style === 'scene' && a.mode !== 'part' && (
              <p>
                {a.mode === 'creative'
                  ? '创意场景：整图重绘，允许调整构图与机位，场景最真；结构可能被模型重画。'
                  : '精确产品：保留参考图里的产品像素，只把背景重绘成所选场景，形体最稳但边缘融合较弱。'}
              </p>
            )}
            <h4>场景与光线</h4>
            <Seg
              items={['白底棚拍', '实景摄影']}
              active={+(a.style === 'scene')}
              change={(i) => {
                const style = i ? 'scene' : 'white-background'
                const mode =
                  style === 'scene' && (a.mode === 'enhance' || a.mode === 'shadow')
                    ? 'creative'
                    : a.mode
                set({ style, mode })
                setScenes([sceneOf({ ...a, style, mode }).id])
              }}
            />
            <CheckList list={presets(a)} selected={scenes} change={chooseScenes} />
            <textarea
              value={a.description}
              rows={2}
              placeholder="补充场景，例如：浅灰石材台面，侧面柔光"
              onChange={(e) => set({ description: e.target.value })}
            />
            <h4>参考图与清晰度</h4>
            <select
              aria-label="清晰度"
              value={a.resolution}
              onChange={(e) => set({ resolution: e.target.value as Ai['resolution'] })}
            >
              {RESOLUTIONS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label} · {t.note}
                </option>
              ))}
            </select>
            <textarea
              placeholder="额外要求，追加到每张提示词"
              value={a.extra}
              rows={2}
              onChange={(e) => set({ extra: e.target.value })}
            />
            <details>
              <summary>提示词预览与自定义</summary>
              <p>当前机位预览；执行时按各项重算。手动覆盖后，批量共用正文。</p>
              <div className="prompt">{prompt}</div>
              <textarea
                rows={4}
                value={a.override}
                placeholder="留空自动填写，或输入自定义正文"
                onChange={(e) => set({ override: e.target.value })}
              />
            </details>
          </>
        )}
      </fieldset>
      <div className="summaryCol">
        <div className="row">
          <strong>任务清单</strong>
          <span className="fill" />
          <b className="count">{total} 张</b>
        </div>
        <p>
          {autoAngles
            ? `${variants.length} 种配色 × ${scenes.length} 个场景 × 每场景 ${sceneAngles.length || 3} 个适配角度`
            : `${variants.length} 种配色 × ${angles.length} 个机位 × ${ai ? scenes.length : lamps.length} 个${
                ai ? '场景' : '灯光'
              }`}
        </p>
        <button
          className="wide"
          disabled={!!busy}
          onClick={() => {
            s.setDelivery(0)
            open('交付中心')
          }}
        >
          {p.output.format.toUpperCase()} · {dimensions(p.output).join(' × ')} · {p.output.ratio}
          <ChevronRight />
        </button>
        {ai && (
          <fieldset disabled={!!busy}>
            <label className="row">
              估算单价（元 / 张）
              <input
                className="tiny"
                type="number"
                min={0}
                step="0.01"
                value={a.rate || ''}
                placeholder="可选"
                onChange={(e) => set({ rate: Math.max(0, +e.target.value) })}
              />
            </label>
            <small>
              预计 {a.rate ? '¥' + (total * a.rate).toFixed(2) : '费用未知'}，未计探测、尺寸降级和重试。
            </small>
            <button className="wide" onClick={() => open('服务设置')}>
              <Settings2 />
              {ready ? endpoint.config.model : '先配置图像服务'}
            </button>
            <div className="warning">
              仅发送提示词及{apiRefs(endpoint.capability, a)}至 {endpoint.config.baseUrl || '已配置端点'}
              ，不上传 CAD。首次或缓存失效会先探测，最多 3 次，可能计费。AI
              图保留生成背景。按清晰度档位合成，再在本地缩放至交付尺寸。
            </div>
            <label className="check">
              <input type="checkbox" checked={agreed} onChange={(e) => agree(e.target.checked)} />
              确认发送参考图并接受可能的费用
            </label>
          </fieldset>
        )}
        {!busy ? (
          <button className="primary wide large" disabled={!can || !total} onClick={() => run(list)}>
            {ai ? <Sparkles /> : <Camera />}开始{ai ? '生成' : '渲染'} {total} 张
          </button>
        ) : (
          <>
            <progress
              value={success.length + jobs.filter((j) => j.state === '失败').length}
              max={jobs.length}
            />
            <p>{s.paused ? '本张结束后暂停' : busy}</p>
            <div className="row">
              <button onClick={s.togglePause}>
                {s.paused ? <Play /> : <Pause />}
                {s.paused ? '继续' : '暂停'}
              </button>
              <button onClick={s.cancel}>
                <Square />
                取消队列
              </button>
            </div>
          </>
        )}
        {!!jobs.length && (
          <>
            <h4>
              最近队列 · {success.length} / {jobs.length}
            </h4>
            <div className="jobs scroll">
              {jobs.map((t, i) => (
                <div key={t.id}>
                  <div className="row">
                    <span>
                      {i + 1}. {t.variant} / {t.shot.label} / {t.scene}
                    </span>
                    <small className={t.state === '失败' ? 'bad' : ''}>{t.state}</small>
                  </div>
                  {t.error && <small className="bad">{t.error}</small>}
                </div>
              ))}
            </div>
            {!!failed.length &&
              !busy &&
              (failed[0].kind === kind ? (
                <button
                  className="wide"
                  disabled={ai && (!ready || !agreed)}
                  onClick={() => run(failed, true)}
                >
                  <RefreshCw />
                  按原配置重试 {failed.length} 项
                </button>
              ) : (
                <small>切换到原出图模式可重试。</small>
              ))}
            {!!urls.length && !busy && (
              <div className="row">
                <button onClick={() => open('成片历史')}>查看成片</button>
                <button onClick={() => zipImages(urls, p.name + '_批量')}>
                  <Download />
                  打包 ZIP
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
export function History({ s }: { s: Workspace }) {
  const { p, focus, setFocus, restore, update } = s,
    [ratio, slide] = useState(0),
    [edges, overlay] = useState(false),
    [picking, pick] = useState(false),
    [code, select] = useState(0),
    [change, text] = useState(''),
    [ok, agree] = useState(false)
  const r = p.results.find((t) => t.id === focus) || p.results[0]
  useEffect(() => {
    slide(0)
    overlay(false)
    select(0)
    pick(false)
    agree(false)
    text('')
  }, [r?.id])
  async function choose(e: React.MouseEvent<HTMLDivElement>) {
    if (!picking || !r?.hitMap || s.busy) return
    const rect = e.currentTarget.getBoundingClientRect(),
      x = e.clientX - rect.left,
      y = e.clientY - rect.top
    try {
      const img = await loadImage(r.hitMap),
        pos = containedPixel(x, y, rect.width, rect.height, img.width, img.height)
      const ctx = canvas(1)
      if (pos) ctx.drawImage(img, pos[0], pos[1], 1, 1, 0, 0, 1, 1)
      const [a, b, c] = ctx.getImageData(0, 0, 1, 1).data,
        id = (a << 16) + (b << 8) + c
      select(r.partNames?.[id] ? id : 0)
      agree(false)
      if (!r.partNames?.[id]) s.notify('没有选中部件，请点击产品表面')
    } catch {
      s.notify('部件映射无法读取')
    }
  }
  if (!r)
    return (
      <div className="empty">
        <Images />
        <h3>还没有成片</h3>
        <p>本地渲染和 AI 生成的结果都会保存到这里。</p>
        <button className="primary" onClick={() => s.open('生产队列')}>
          开始出图
        </button>
      </div>
    )
  return (
    <div className="history">
      <div className="film scroll">
        {p.results.map((t) => (
          <button
            disabled={!!s.busy}
            className={r.id === t.id ? 'on' : ''}
            key={t.id}
            onClick={() => {
              setFocus(t.id)
              slide(0)
              overlay(false)
            }}
          >
            <img src={t.url} />
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <div className="preview">
        <div className={'compare' + (picking ? ' picking' : '')} onClick={choose}>
          <img alt="成片预览" src={r.url} draggable={false} />
          {r.before && (
            <img className="over" src={r.before} style={{ clipPath: `inset(0 ${100 - ratio}% 0 0)` }} />
          )}
          {r.mask && edges && <img className="over" src={r.mask} />}
        </div>
        {r.before && (
          <div className="row">
            原图
            <input
              type="range"
              aria-label="原图对比"
              value={ratio}
              onChange={(e) => slide(+e.target.value)}
            />
            成片
            {r.mask && (
              <button className={edges ? 'on' : ''} onClick={() => overlay(!edges)}>
                轮廓叠加
              </button>
            )}
          </div>
        )}
        {picking && (
          <div className="retouch">
            <strong>{code ? '已选中 · ' + r.partNames?.[code] : '点击上图选择要修改的部件'}</strong>
            <textarea
              disabled={!!s.busy}
              placeholder="例如：将灯罩换成哑光红色"
              value={change}
              onChange={(e) => {
                text(e.target.value)
                agree(false)
              }}
            />
            <small>
              按原图像素合成，忽略未选区域的生成内容，另存为
              PNG。将向配置的服务发送整张成片（含水印）、要求及可用的蒙版。首次探测、降级或重试可能另行计费。
            </small>
            {s.busy ? (
              <div className="row">
                {s.busy}
                <button onClick={s.cancel}>取消</button>
              </div>
            ) : isEndpointReady(s.endpoint.config).ok ? (
              <>
                <label className="check">
                  <input type="checkbox" checked={ok} onChange={(e) => agree(e.target.checked)} />
                  确认发送成片至 {s.endpoint.config.model} 并接受可能的费用
                </label>
                <button
                  className="primary"
                  disabled={!ok || !code || !change.trim()}
                  onClick={() => {
                    agree(false)
                    s.retouch(r, code, r.partNames![code], change.trim())
                  }}
                >
                  重绘选中部件
                </button>
              </>
            ) : (
              <button onClick={() => s.open('服务设置')}>配置图像服务</button>
            )}
          </div>
        )}
        <h4>{r.name}</h4>
        <small>
          {new Date(r.when).toLocaleString()} · {r.note}
        </small>
        {r.prompt && (
          <details>
            <summary>生成提示词和参数</summary>
            <div className="prompt">
              {modes[r.ai.mode][0]} · {r.frame.view} · {r.ai.resolution}
              <br />
              {r.prompt}
            </div>
          </details>
        )}
        <div className="row wrap">
          <button className="primary" onClick={() => download(r.url, r.name)}>
            <Download />
            下载
          </button>
          {r.hitMap && (
            <button
              disabled={!!s.busy}
              className={picking ? 'on' : ''}
              onClick={() => {
                pick(!picking)
                slide(0)
                overlay(false)
                agree(false)
              }}
            >
              <Sparkles />
              {picking ? '结束选件' : '在成片中选件'}
            </button>
          )}
          <button disabled={!!s.busy} onClick={() => restore(r)}>
            <RotateCcw />
            恢复设置
          </button>
          <button onClick={() => zipImages(p.results, p.name + '_全部成片')}>
            <Package />
            全部打包
          </button>
          <Icon
            disabled={!!s.busy}
            title="删除成片"
            onClick={() => {
              if (confirm('删除这张成片？')) update({ results: p.results.filter((t) => t.id !== r.id) })
            }}
          >
            <Trash2 />
          </Icon>
        </div>
      </div>
    </div>
  )
}
