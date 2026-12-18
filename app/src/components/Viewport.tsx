import { useEffect, useRef, useState } from 'react'
import {
  Axis3D,
  Box,
  Camera,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Frame,
  Hand,
  Lock,
  LockOpen,
  Minus,
  Orbit,
  Pause,
  Pentagon,
  Play,
  Plus,
  Scan,
  SquareDashed,
  Waypoints,
} from 'lucide-react'
import { Icon } from './Controls'
import { MODE_LABEL, PICK_MODES } from '../types'
import { type Workspace } from '../lib/workspace'
import { views } from '../lib/studio'
import { dimensions } from '../lib/imaging'
export default function Viewport({ s }: { s: Workspace }) {
  const {
    stage,
    element,
    mode,
    setMode,
    tool,
    setTool,
    p,
    f,
    play,
    setPlay,
    edit,
    jump,
    busy,
    picked,
    shots,
    open,
  } = s
  const start = useRef<number[]>(),
    [rect, box] = useState<number[]>(),
    strip = useRef<HTMLDivElement>(null),
    [thumbs, setThumbs] = useState<Record<string, string>>({}),
    [size, setSize] = useState([1, 1])
  const [w, h] = size
  useEffect(() => {
    const el = element.current!
    const ro = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    const v = stage.current
    if (!v || busy || play) return
    let stop = false
    const t = setTimeout(async () => {
      try {
        await v.waitTextures()
        for (const shot of shots) {
          if (stop) return
          const src = v.thumbnail(shot)
          setThumbs((a) => ({ ...a, [shot.id]: src }))
          await new Promise((ok) => setTimeout(ok, 30))
        }
      } catch {}
    }, 260)
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [
    s.model,
    shots,
    f.paint,
    f.light,
    f.hidden,
    f.cut,
    f.plane,
    f.camera?.fov,
    f.camera?.projection,
    !!busy,
    play,
  ])
  const [dw, dh] = dimensions(p.output),
    a = Math.min(w / dw, h / dh),
    side = Math.min(dw, dh) * a
  const lines = f.dimensions && !play ? stage.current?.dimensions(w / h) : []
  const nav = (t: typeof tool) => setTool(t === tool ? 'rotate' : t)
  return (
    <section className="center">
      <div
        className={'stage ' + tool}
        style={{
          backgroundColor: f.light.background,
          backgroundImage: f.light.backdrop ? `url(${f.light.backdrop})` : undefined,
        }}
      >
        <canvas
          ref={element}
          aria-label="模型交互视口"
          onPointerDown={(e) => {
            if (e.button !== 0) return
            start.current = [e.clientX, e.clientY]
            if (tool === 'box') e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (!start.current || tool !== 'box') return
            const [x, y] = start.current,
              b = e.currentTarget.getBoundingClientRect()
            box([
              Math.min(x, e.clientX) - b.left,
              Math.min(y, e.clientY) - b.top,
              Math.abs(x - e.clientX),
              Math.abs(y - e.clientY),
            ])
          }}
          onPointerCancel={() => {
            box(undefined)
            start.current = undefined
          }}
          onPointerUp={(e) => {
            const origin = start.current,
              v = stage.current
            box(undefined)
            start.current = undefined
            if (!origin || !v || busy || play) return
            const add = e.shiftKey || e.ctrlKey || e.metaKey
            if (tool === 'box') {
              s.choose(v.inRect(origin, [e.clientX, e.clientY]), add)
              setTool('rotate')
              return
            }
            if (Math.hypot(e.clientX - origin[0], e.clientY - origin[1]) > 5) return
            const hit = v.pick(e.clientX, e.clientY, s.smooth && !e.altKey)
            s.choose(hit ? [hit] : [], add)
          }}
        />
        {rect && (
          <div className="boxrect" style={{ left: rect[0], top: rect[1], width: rect[2], height: rect[3] }} />
        )}
        {p.output.guide && (
          <div className="guide" style={{ width: dw * a, height: dh * a }}>
            <div
              style={{
                width: side * (1 - p.output.padding * 0.02),
                height: side * (1 - p.output.padding * 0.02),
              }}
            />
          </div>
        )}
        {lines?.length ? (
          <svg className="dims" width={w} height={h}>
            {lines.map(({ a, b, len, axis }) => (
              <g key={axis}>
                <line x1={a[0] * w} y1={a[1] * h} x2={b[0] * w} y2={b[1] * h} />
                <text x={((a[0] + b[0]) * w) / 2} y={((a[1] + b[1]) * h) / 2}>
                  {axis} {+len.toFixed(2)} {f.unit}
                </text>
              </g>
            ))}
          </svg>
        ) : null}
        {!play && (
          <div className="stageTools floating">
            {PICK_MODES.map((m, i) => (
              <button
                key={m}
                title={`${MODE_LABEL[m]}选择 (${i + 1})`}
                aria-keyshortcuts={String(i + 1)}
                aria-pressed={mode === m}
                className={mode === m ? 'pickMode on' : 'pickMode'}
                onClick={() => setMode(m)}
              >
                {[<CircleDot />, <Waypoints />, <Pentagon />, <Box />][i]}
                {MODE_LABEL[m]}
              </button>
            ))}
            <i />
            {mode === 'face' && (
              <button
                title="开启后，单击会连选平滑相接的面。按住 Alt 或 Option 单击可临时只选一个面。"
                aria-pressed={s.smooth}
                className={s.smooth ? 'smoothPick on' : 'smoothPick'}
                onClick={() => setMode('face', !s.smooth)}
              >
                平滑连选
              </button>
            )}
            <Icon title="旋转" className={tool === 'rotate' ? 'on' : ''} onClick={() => nav('rotate')}>
              <Orbit />
            </Icon>
            <Icon title="平移" className={tool === 'pan' ? 'on' : ''} onClick={() => nav('pan')}>
              <Hand />
            </Icon>
            <Icon
              title="框选部件（包含遮挡项）"
              className={tool === 'box' ? 'on' : ''}
              onClick={() => nav('box')}
            >
              <SquareDashed />
            </Icon>
          </div>
        )}
        {!play && (
          <div className="stageZoom floating">
            <Icon
              title={f.locked ? '解锁机位' : '锁定机位'}
              className={f.locked ? 'on' : ''}
              onClick={() => edit({ locked: !f.locked })}
            >
              {f.locked ? <Lock /> : <LockOpen />}
            </Icon>
            <Icon
              title="放大"
              disabled={f.locked}
              onClick={() => edit({ camera: stage.current!.zoomBy(1.15) }, 'zoom')}
            >
              <Plus />
            </Icon>
            <Icon
              title="缩小"
              disabled={f.locked}
              onClick={() => edit({ camera: stage.current!.zoomBy(0.87) }, 'zoom')}
            >
              <Minus />
            </Icon>
            <Icon title="居中适配 (F)" disabled={f.locked} onClick={() => jump(views(f)[0])}>
              <Scan />
            </Icon>
            <Icon
              title="画幅安全框"
              className={p.output.guide ? 'on' : ''}
              onClick={() => s.update({ output: { ...p.output, guide: !p.output.guide } })}
            >
              <Frame />
            </Icon>
          </div>
        )}
        <div className="stageBar">
          <span className="viewLabel">
            <Axis3D />
            {f.view} · {f.camera?.projection === 'orthographic' ? '正交' : '透视'}
          </span>
          <small
            className={!play && (mode === 'face' || tool === 'box' || tool === 'sample') ? 'pickHint' : ''}
          >
            {play ? (
              '转台预览中'
            ) : tool === 'sample' ? (
              '单击来源部件复制材质'
            ) : tool === 'box' ? (
              '拖出矩形框选择部件'
            ) : picked.length ? (
              <>
                已选 {s.pickLabel}
                <span> · Shift 多选</span>
              </>
            ) : mode === 'face' ? (
              s.smooth ? (
                '单击平滑连选'
              ) : (
                '单击模型选面'
              )
            ) : (
              '单击选择 · 拖动旋转 · 滚轮缩放'
            )}
          </small>
          <button className="floating" onClick={() => setPlay(!play)}>
            {play ? <Pause /> : <Play />} 360°
          </button>
        </div>
      </div>
      <div className="shotDock">
        <div className="row">
          <strong>
            <Camera />
            机位
          </strong>
          <small>{s.auto.length ? `智能推荐 ${s.auto.length}` : '固定视角'}</small>
          <span className="fill" />
          <button className="link" disabled={play} onClick={() => open('保存机位')}>
            <Plus />
            保存机位
          </button>
          <Icon title="前一组" onClick={() => strip.current?.scrollBy({ left: -305, behavior: 'smooth' })}>
            <ChevronLeft />
          </Icon>
          <Icon title="后一组" onClick={() => strip.current?.scrollBy({ left: 305, behavior: 'smooth' })}>
            <ChevronRight />
          </Icon>
        </div>
        <div className="shots" ref={strip}>
          {shots.map((t) => (
            <button
              key={t.id}
              disabled={play || f.locked}
              onClick={() => jump(t)}
              className={f.view === t.label ? 'chosen' : ''}
              title={t.label}
            >
              <div style={{ background: f.light.background }}>
                {thumbs[t.id] && <img src={thumbs[t.id]} />}
              </div>
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
