import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Viewer } from './viewer'
import { parseCadFile, type ParsedModel } from './parseCad'
import { composeCandidates } from './framing'
import {
  type Project,
  type Brand,
  type Frame,
  type Shot,
  type Result,
  type Finish,
  type Vec,
  uid,
  views,
  composeModels,
  newProject,
  whole,
  alter,
  entityKey,
  selectionForMode,
  selectionLabel,
  shareVariants,
  sampleVariants,
  styleLamp,
  surface,
} from './studio'
import {
  read,
  write,
  saveProject,
  identify,
  importProject,
  recent,
  forget,
  type Recent,
  safe,
} from './projects'
import { type Selection, type PickMode, PICK_MODES } from '../types'
import { downloadBlob, type ConditionPackInput, CONDITION_PACK_CHANNELS } from './exportPack'
import { localImage, tick, turntableHtml, zipImages } from './imaging'
import { renderJob, retouchPhoto, type Job } from './renderJobs'
import { useEndpoint } from './useEndpoint'
import { redact, type Capability } from './provider'
export type Dialog =
  | '项目管理'
  | '品牌素材'
  | '服务设置'
  | '生产队列'
  | '交付中心'
  | '成片历史'
  | '快捷操作'
  | '中文指令'
  | '版本记录'
  | '保存配色'
  | '保存机位'
  | '创建分组'
  | '保存版本'
  | ''
export type Workspace = ReturnType<typeof useWorkspace>
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const samples = ['as1-oc-214.stp', 'studio-lamp.brep']
const brandInitial: Brand = {
  colors: ['#18283f', '#e1e7ef', '#bbc8d4', '#0b8885', '#e59847', '#d8463e', '#426ade', '#ffffff'],
  backgrounds: [],
}
export function useWorkspace() {
  const endpoint = useEndpoint(),
    [doc, setDoc] = useState<Project>(),
    latest = useRef<Project>(),
    p = doc!,
    f = p?.frame
  const [brand, setBrand] = useState<Brand>(brandInitial),
    [models, setModels] = useState<ParsedModel[]>([]),
    [recents, setRecents] = useState<Recent[]>([]),
    [dialog, open] = useState<Dialog>('')
  const [message, say] = useState(''),
    timer = useRef<number>()
  function notify(s: string) {
    say(s)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => say(''), 4300)
  }
  const [loading, setLoading] = useState('正在打开工作台'),
    [save, setSave] = useState('本地保存'),
    [busy, setBusy] = useState(''),
    [paused, setPaused] = useState(false),
    pause = useRef(false),
    controller = useRef<AbortController>(),
    [jobs, setJobs] = useState<Job[]>([])
  const [play, setPlay] = useState(false),
    [mode, setPickMode] = useState<PickMode>('solid'),
    [smooth, setSmooth] = useState(false),
    [tool, setTool] = useState<'rotate' | 'pan' | 'box' | 'sample'>('rotate'),
    [picked, select] = useState<Selection[]>([]),
    [focus, setFocus] = useState(''),
    [tab, setTab] = useState(0),
    [auto, setAuto] = useState<Shot[]>([]),
    [pack, setPack] = useState<ConditionPackInput>(),
    [size, setSize] = useState(2048),
    [delivery, setDelivery] = useState(0),
    [kind, setKind] = useState<Job['kind']>('local')
  const element = useRef<HTMLCanvasElement>(null),
    stage = useRef<Viewer>(),
    applying = useRef(false),
    manual = useRef<Frame>(),
    undo = useRef<Frame[]>([]),
    redo = useRef<Frame[]>([]),
    merge = useRef({ at: 0, key: '' })
  const model = useMemo(
    () => (models.length && f ? composeModels(models, f.positions, f.explode) : undefined),
    [models, f?.positions, f?.explode],
  )
  const parts = model?.data.parts ?? []
  const shots = useMemo(
    () => (f ? [...p.shots, ...views(f), ...auto] : []),
    [p?.shots, f?.up, f?.front, auto],
  )
  const chosen = picked.at(-1),
    part = parts.find((t) => t.id === chosen?.partId),
    pickLabel = useMemo(() => selectionLabel(picked, part), [picked, part])
  function put(item?: Project) {
    latest.current = item
    setDoc(item)
  }
  function update(patch: Partial<Project>) {
    if (latest.current) put({ ...latest.current, ...patch })
  }
  function edit(patch: Partial<Frame>, key = '') {
    const old = latest.current?.frame
    if (!old || controller.current) return
    const now = Date.now()
    if (!key || key !== merge.current.key || now - merge.current.at > 550) {
      undo.current.push(old)
      if (undo.current.length > 65) undo.current.shift()
    }
    merge.current = { at: now, key }
    redo.current = []
    const frame = { ...old, ...patch }
    if (key === 'orbit') manual.current = frame
    setPack(undefined)
    update({ frame })
  }
  function step(back = true) {
    const from = back ? undo : redo,
      to = back ? redo : undo,
      previous = from.current.pop()
    if (!previous) return
    to.current.push(latest.current!.frame)
    merge.current.key = ''
    setPack(undefined)
    select((items) => items.filter((s) => !previous.hidden.includes(s.partId)))
    update({ frame: previous })
  }
  function changeBrand(diff: Partial<Brand>) {
    const next = { ...brand, ...diff }
    setBrand(next)
    write({ brand: next }).catch(() => notify('素材库写入失败，请检查浏览器存储空间'))
  }
  function refresh() {
    recent()
      .then(setRecents)
      .catch(() => notify('最近项目不可用'))
  }
  function reset() {
    batch.current = undefined
    undo.current = []
    redo.current = []
    merge.current.key = ''
    select([])
    setTab(0)
    setPickMode('solid')
    setSmooth(false)
    setTool('rotate')
    setJobs([])
    setFocus('')
    setPack(undefined)
    setAuto([])
    setPlay(false)
    open('')
  }
  async function persist(item: Project) {
    try {
      await saveProject(item)
      if (latest.current === item) setSave('已保存到本机')
    } catch {
      setSave('未保存 · 请备份')
      notify('浏览器存储失败，请导出项目包备份')
    }
  }
  useEffect(() => {
    if (!p) return
    setSave('保存中…')
    const id = setTimeout(() => persist(p), 350)
    return () => clearTimeout(id)
  }, [p])
  useEffect(() => {
    const flush = () => {
      if (latest.current) void persist(latest.current)
    }
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [])
  useEffect(() => {
    refresh()
    read<Brand>('brand')
      .then((t) => {
        if (t) setBrand(t)
      })
      .catch(() => {})
    read<string>('last')
      .then(async (id) => {
        if (id) {
          const d = await read<Project>('doc:' + id)
          if (d) return load(d)
        }
        setLoading('')
      })
      .catch(() => {
        notify('本机存储不可用，请定期导出项目包')
        setLoading('')
      })
  }, [])
  useEffect(() => {
    if (dialog === '项目管理') refresh()
    if (dialog) setPlay(false)
  }, [dialog])
  async function home() {
    if (p) await persist(p)
    await write({ last: null }).catch(() => {})
    reset()
    put()
    setModels([])
    refresh()
  }
  async function remove(id: string) {
    if (confirm('确定移除此本地项目和它的历史记录？')) {
      await forget(id)
      refresh()
    }
  }
  async function load(item: File | Project | string, example = -1, append = false) {
    if (controller.current) return
    setLoading(append ? '正在解析组合模型' : '正在解析 CAD')
    try {
      if (latest.current) await persist(latest.current)
      if (example >= 0) {
        const res = await fetch('/samples/' + samples[example])
        if (!res.ok) throw Error('无法载入示例')
        item = new File([await res.blob()], samples[example])
      }
      if (append && item instanceof File) {
        if (p.versions.length && !confirm('追加模型会清空旧组合的版本记录。建议先导出项目包，是否继续？'))
          return
        await identify(item)
        const extra = await parseCadFile(item),
          list = [...models, extra],
          positions: Vec[] = models.map((_, i) => f.positions[i] || [0, 0, 0])
        positions.push([model!.data.bboxSize[0] * 1.15 + positions.at(-1)![0], 0, 0])
        setModels(list)
        reset()
        setTab(2)
        update({
          files: [...p.files, item],
          frame: { ...f, positions, camera: undefined, view: '45° 主视' },
          versions: [],
        })
        return
      }
      let next: Project | undefined
      let fresh = false
      if (typeof item === 'string') next = await read<Project>('doc:' + item)
      else if (item instanceof File) {
        if (/\.rfpack$/i.test(item.name)) next = await importProject(item)
        else {
          const id = await identify(item)
          next = await read<Project>('doc:' + id).catch(() => undefined)
          if (!next) {
            next = newProject(item, id)
            fresh = true
          }
        }
      } else next = item
      if (!next) throw Error('项目已移除')
      const list: ParsedModel[] = []
      for (const file of next.files) {
        if (file.size > 100 * 1024 * 1024) throw Error('单个 CAD 文件不得超过 100 MB')
        list.push(await parseCadFile(file))
      }
      if (fresh && example === 0) {
        next.variants = sampleVariants(list[0].data.parts)
        next.frame.paint = next.variants[0].paint
        next.name = '精密装配件'
        next.frame.front = [0, 1, 0]
        next.frame.up = [0, 0, 1]
      }
      if (fresh && example === 1) next.example = 'lamp'
      if (next.example === 'lamp') {
        const variants = styleLamp(list[0].data.parts)
        if (fresh) {
          next.variants = variants
          next.frame.paint = variants[0].paint
          next.name = '弧光台灯'
          next.frame.front = [0, -1, 0]
          next.frame.up = [0, 0, 1]
        }
      }
      reset()
      setModels(list)
      put(next)
    } catch (e) {
      notify(errorText(e))
    } finally {
      setLoading('')
    }
  }
  function detach() {
    if (models.length <= 1 || !confirm('移除最后一个模型及其编辑记录？组合版本记录也会清空。')) return
    const prefix = models.length - 1 + '/'
    const clean = (paint: Frame['paint']) => ({
      surfaces: Object.fromEntries(Object.entries(paint.surfaces).filter(([id]) => !id.startsWith(prefix))),
      details: Object.fromEntries(
        Object.entries(paint.details).filter(([, d]) => !d.target.partId.startsWith(prefix)),
      ),
    })
    setModels(models.slice(0, -1))
    reset()
    setTab(2)
    update({
      files: p.files.slice(0, -1),
      versions: [],
      variants: p.variants.map((v) => ({ ...v, paint: clean(v.paint) })),
      groups: p.groups
        .map((g) => ({ ...g, ids: g.ids.filter((i) => !i.startsWith(prefix)) }))
        .filter((g) => g.ids.length),
      frame: {
        ...f,
        positions: f.positions.slice(0, -1),
        paint: clean(f.paint),
        hidden: [],
        camera: undefined,
        view: '45° 主视',
      },
    })
  }
  useLayoutEffect(() => {
    if (!p || !element.current) return
    try {
      const v = (stage.current = new Viewer(element.current))
      v.onHighlightWarning = notify
      v.onCameraChange = (c) => {
        if (!applying.current && !controller.current) edit({ camera: c, view: '自由视角' }, 'orbit')
      }
      const ro = new ResizeObserver(() => {
        const el = element.current
        if (el) v.resize(el.clientWidth, el.clientHeight)
      })
      ro.observe(element.current)
      v.resize(element.current.clientWidth, element.current.clientHeight)
      return () => {
        ro.disconnect()
        v.dispose()
        stage.current = undefined
      }
    } catch {
      notify('无法启用 WebGL 2，请开启硬件加速后刷新')
    }
  }, [p?.id])
  useLayoutEffect(() => {
    if (!model || !stage.current) return
    applying.current = true
    try {
      stage.current.load(model)
    } finally {
      applying.current = false
    }
  }, [model])
  useLayoutEffect(() => {
    if (!model || !stage.current || !f) return
    if (manual.current === f) {
      manual.current = undefined
      return
    }
    try {
      stage.current.applyFrame(f)
      if (!f.camera) update({ frame: { ...f, camera: stage.current.getCameraState() } })
    } catch (e) {
      notify(errorText(e))
    }
  }, [model, f])
  useLayoutEffect(() => {
    const v = stage.current
    if (!v) return
    v.setPickMode(mode)
    v.setNavigationMode(tool === 'pan' ? 'pan' : 'rotate')
    v.setInteractionEnabled(!busy && !play && !f.locked && tool !== 'box' && tool !== 'sample')
    v.highlightMany(picked.filter((t) => !f.hidden.includes(t.partId)))
  }, [mode, model, picked, f?.hidden, f?.locked, f?.up, tool, !!busy, play])
  useEffect(() => {
    if (!model || !stage.current || busy) return
    const v = stage.current,
      c = new AbortController()
    const t = setTimeout(
      () =>
        composeCandidates(v, { size: 128, batch: 4, signal: c.signal })
          .then((list) => {
            if (!c.signal.aborted) {
              v.setCameraCandidates(list)
              setAuto(list.map((s, i) => ({ ...s, id: 'suggest-' + i, label: `推荐 ${i + 1}` })))
            }
          })
          .catch(() => {}),
      400,
    )
    return () => {
      c.abort()
      clearTimeout(t)
    }
  }, [model, f?.hidden, !!busy])
  useEffect(() => {
    if (!play || !stage.current) return
    const v = stage.current,
      cam = v.getCameraState()
    let prev = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      v.orbitAngle(((now - prev) * Math.PI) / 6000)
      prev = now
    }, 40)
    return () => {
      clearInterval(timer)
      if (stage.current === v) v.restoreCamera(cam)
    }
  }, [play, p?.id])
  function jump(s: Shot) {
    if (f.locked || !stage.current) return
    const camera = stage.current.move(s)
    edit({ camera, up: camera.up || f.up, view: s.label })
  }
  function visible(ids: string[], show: boolean) {
    const set = new Set(f.hidden)
    for (const id of ids)
      if (show) set.delete(id)
      else set.add(id)
    if (parts.every((t) => set.has(t.id))) {
      notify('至少保留一个可见部件')
      return false
    }
    edit({ hidden: [...set] })
    if (!show) select(picked.filter((t) => !ids.includes(t.partId)))
    return true
  }
  function paint(patch: Finish | null, key = '') {
    if (!picked.length) return notify('请先在左侧或画面中选择部件')
    edit({ paint: alter(f.paint, picked, patch) }, key)
  }
  function setMode(next: PickMode, linkFaces = smooth) {
    setPickMode(next)
    setSmooth(linkFaces)
    setTool('rotate')
    select((items) => selectionForMode(items, next, linkFaces))
  }
  function choose(items: Selection[], add = false) {
    if (tool === 'sample') {
      const s = items[0],
        t = parts.find((p) => p.id === s?.partId)
      if (!t) return
      const src = surface(t, f.paint)
      paint({
        color: stage.current!.selectionColor(s),
        preset: src.id,
        roughness: src.roughness,
        metalness: src.metalness,
        grain: src.grain,
        texture: src.texture,
      })
      setTool('rotate')
      return
    }
    const keys = new Set(picked.map(entityKey)),
      incoming = new Set(items.map(entityKey))
    select(
      add
        ? [
            ...picked.filter((t) => !incoming.has(entityKey(t))),
            ...items.filter((t) => !keys.has(entityKey(t))),
          ]
        : items,
    )
  }
  function restore(r: Result) {
    if (r.sourceCount !== p.files.length || (r.sources && r.sources.some((s, i) => s !== p.files[i].name)))
      return notify('当前模型组合与生成时不同，无法恢复')
    edit(r.frame)
    update({ ai: r.ai, output: r.output, batch: undefined })
    setKind(r.prompt ? 'ai' : 'local')
    select(parts.filter((t) => r.targets.includes(t.id)).map(whole))
    open('')
    notify('已恢复场景和出图设置')
  }
  function togglePause() {
    pause.current = !pause.current
    setPaused(pause.current)
  }
  async function task(label: string, fn: (v: Viewer, signal: AbortSignal) => Promise<void>) {
    const v = stage.current
    if (controller.current || !v) return
    const c = (controller.current = new AbortController())
    setBusy(label)
    v.setInteractionEnabled(false)
    try {
      await tick()
      c.signal.throwIfAborted()
      await fn(v, c.signal)
    } catch (e) {
      notify(c.signal.aborted ? '任务已取消' : errorText(e))
    } finally {
      pause.current = false
      setPaused(false)
      controller.current = undefined
      setBusy('')
      v.applyFrame(f)
      v.highlightMany(picked.filter((t) => !f.hidden.includes(t.partId)))
      v.setInteractionEnabled(!f.locked && tool !== 'box' && tool !== 'sample')
    }
  }
  async function capture() {
    await task('正在生成通道', async (v, signal) => {
      await v.waitTextures()
      const channels: ConditionPackInput['channels'] = {},
        camera = v.getCameraState()
      for (const [i, id] of CONDITION_PACK_CHANNELS.entries()) {
        setBusy(`通道 ${i + 1} / 6`)
        await tick()
        signal.throwIfAborted()
        channels[id] = v.renderChannel(id, size, size)
      }
      const noAssets = JSON.parse(
        JSON.stringify(f, (k, value) => (['hdr', 'texture', 'backdrop'].includes(k) ? !!value : value)),
      )
      setPack({
        canvasWidth: size,
        canvasHeight: size,
        channels,
        camera,
        cameraLabel: f.view,
        fileName: p.files[0].name,
        faceCount: model!.data.faces.length,
        triangles: model!.data.totalTriangles,
        bboxSize: model!.data.bboxSize,
        parts: parts.map((t) => ({
          ...t,
          visible: !f.hidden.includes(t.id),
          color: surface(t, f.paint).color,
        })),
        snapshot: { id: uid(), scene: { project: p.id, files: p.files.map((t) => t.name), frame: noAssets } },
      })
      notify('六通道已按同一机位生成')
    })
  }
  async function share3D(all: boolean) {
    await task('正在生成三维分享页', async (v, signal) => {
      const { sharePage } = await import('./sharing')
      signal.throwIfAborted()
      const html = sharePage(v, model!, p, all)
      signal.throwIfAborted()
      downloadBlob(new Blob([html], { type: 'text/html' }), safe(p.name) + '_3D.html')
    })
  }
  async function spinExport(count: number, html: boolean, all: boolean) {
    await task('准备转台', async (v, signal) => {
      const list = shareVariants(p, all),
        data: { name: string; frames: string[] }[] = []
      for (const [i, variant] of list.entries()) {
        const frame = { ...f, paint: variant.paint }
        v.applyFrame(frame)
        await v.waitTextures()
        const frames: string[] = []
        for (let j = 0; j < count; j++) {
          setBusy(`转台帧 ${i * count + j + 1} / ${count * list.length}`)
          await tick()
          signal.throwIfAborted()
          if (j) v.orbitAngle((2 * Math.PI) / count)
          frames.push(
            await localImage(
              v,
              frame,
              {
                ...p.output,
                size: html ? Math.min(1024, p.output.size) : p.output.size,
                format: html ? 'webp' : p.output.format,
                trim: false,
              },
              brand,
            ),
          )
        }
        data.push({ name: variant.name, frames })
      }
      signal.throwIfAborted()
      if (html)
        downloadBlob(new Blob([turntableHtml(data)], { type: 'text/html' }), safe(p.name) + '_360.html')
      else
        zipImages(
          data.flatMap((t, i) =>
            t.frames.map((url, j) => ({
              url,
              name: `${i + 1}_${safe(t.name)}_${String(j + 1).padStart(3, '0')}.${p.output.format}`,
            })),
          ),
          p.name + '_360',
        )
    })
  }
  async function retouch(r: Result, code: number, partName: string, description: string) {
    await task('正在重绘成片', async (_, signal) => {
      const level = await endpoint.ensureCapability(signal)
      signal.throwIfAborted()
      const results = await retouchPhoto(r, code, partName, description, endpoint.config, level, signal)
      signal.throwIfAborted()
      update({ results: [...results, ...latest.current!.results] })
      setFocus(results[0].id)
      notify('重绘已保存为新成片，保留原图')
    })
  }
  const batch = useRef<{ p: Project; selection: Selection[]; brand: Brand }>()
  async function run(list: Job[], retry = false) {
    if (!list.length) return
    const ai = list[0].kind === 'ai'
    if (!retry || !batch.current) batch.current = { p, selection: picked, brand }
    const snapshot = batch.current
    if (
      retry &&
      (f.explode !== snapshot.p.frame.explode ||
        JSON.stringify(f.positions) !== JSON.stringify(snapshot.p.frame.positions))
    )
      return notify('装配位置已改变，请恢复位置后重试，或按当前设置重新出图')
    const remaining = retry ? jobs.filter((j) => !list.some((t) => t.id === j.id)) : []
    const queue = list.map((t) => ({
      ...t,
      state: '等待' as Job['state'],
      error: undefined as string | undefined,
    }))
    setJobs([...remaining, ...queue])
    await task(ai ? '正在确认端点能力' : '准备本地渲染', async (v, signal) => {
      let level: Capability = 'UNKNOWN'
      const report = (i: number, patch: Partial<Job>) => {
        queue[i] = { ...queue[i], ...patch }
        setJobs([...remaining, ...queue])
      }
      try {
        if (ai) {
          level = await endpoint.ensureCapability(signal)
          if (level === 'UNKNOWN') throw Error('未能确认图像能力，请检查服务设置')
        }
        for (let i = 0; i < queue.length; i++) {
          while (pause.current && !signal.aborted) await tick(120)
          signal.throwIfAborted()
          report(i, { state: '执行中' })
          setBusy(`正在出图 ${i + 1} / ${queue.length}`)
          await tick()
          try {
            const results = await renderJob(
              v,
              snapshot.p,
              queue[i],
              parts,
              snapshot.selection,
              snapshot.brand,
              endpoint.config,
              level,
              latest.current!.results.length + 1,
              signal,
            )
            signal.throwIfAborted()
            update({ results: [...results, ...latest.current!.results] })
            report(i, { state: '完成', ids: results.map((t) => t.id) })
            setFocus(results[0].id)
          } catch (e) {
            signal.throwIfAborted()
            report(i, { state: '失败', error: redact(errorText(e), endpoint.config.apiKey) })
          }
        }
        const done = queue.filter((t) => t.state === '完成').length
        if (done === 1 && queue.length === 1) open('成片历史')
        notify(`已完成 ${done} / ${queue.length} 个任务`)
      } catch (e) {
        queue.forEach((j, i) => {
          if (['等待', '执行中'].includes(j.state))
            report(i, {
              state: signal.aborted ? '已取消' : '失败',
              error: signal.aborted ? '' : redact(errorText(e), endpoint.config.apiKey),
            })
        })
        throw e
      }
    })
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (busy || loading) return
      if (e.key === 'Escape') {
        if (dialog) open('')
        else {
          setPlay(false)
          setTool('rotate')
          select([])
        }
        return
      }
      if (!p || play || dialog || /INPUT|SELECT|TEXTAREA/.test((e.target as Element).tagName)) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        step(!e.shiftKey)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void persist(p)
      } else if (e.metaKey || e.ctrlKey) return
      else if (/^[1-4]$/.test(e.key)) setMode(PICK_MODES[+e.key - 1])
      else if (e.key.toLowerCase() === 'f') jump(views(f)[0])
      else if (e.key.toLowerCase() === 'h' && picked.length)
        visible(
          picked.map((s) => s.partId),
          false,
        )
      else if (e.key === '/') {
        e.preventDefault()
        open('中文指令')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return {
    p,
    f,
    update,
    edit,
    brand,
    changeBrand,
    model,
    parts,
    shots,
    picked,
    pickLabel,
    chosen,
    part,
    select,
    choose,
    visible,
    paint,
    jump,
    step,
    canUndo: !!undo.current.length,
    canRedo: !!redo.current.length,
    save,
    mode,
    setMode,
    smooth,
    tool,
    setTool,
    stage,
    element,
    play,
    setPlay,
    loading,
    load,
    detach,
    home,
    remove,
    recents,
    dialog,
    open,
    message,
    notify,
    tab,
    setTab,
    endpoint,
    busy,
    jobs,
    paused,
    togglePause,
    cancel: () => controller.current?.abort(),
    run,
    kind,
    setKind,
    pack,
    capture,
    size,
    resizePack: (n: number) => {
      setSize(n)
      setPack(undefined)
    },
    delivery,
    setDelivery,
    spinExport,
    share3D,
    focus,
    setFocus,
    restore,
    retouch,
    auto,
  }
}
