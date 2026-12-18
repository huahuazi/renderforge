import { zipSync } from 'fflate'
import { dataUrlToBytes, downloadBlob } from './exportPack'
import { safe } from './projects'
import { type Frame, type Brand, type Output, type Project } from './studio'
import type { Viewer } from './viewer'
export function canvas(w: number, h = w) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw Error('浏览器无法创建图片，请降低分辨率')
  return ctx
}
export async function loadImage(url: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  try {
    await img.decode()
  } catch {
    throw Error('图片无法读取。请检查文件格式或生成服务的图片跨域设置。')
  }
  return img
}
export function fileUrl(file: Blob) {
  return new Promise<string>((ok, no) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => no(Error('文件读取失败'))
    r.readAsDataURL(file)
  })
}
/**
 * 把生成服务返回的图片链接就地转成 data URL。
 * 部分网关不返回 b64_json 而是给临时外链 / 图床链接，合成阶段需要把结果画进 canvas
 * 读像素，外链一旦被 CORS 拦截就会在 decode 时失败。这里先尝试抓取转内联；
 * 图片服务端允许跨域时可直接成功，失败则原样返回，由调用方报可读错误。
 * data URL 的 base64 段顺手去掉换行/空格，避免个别网关格式化输出导致解码失败。
 */
export interface InlineImage {
  dataUrl: string
  /** 失败时的诊断：直连/代理各自的 HTTP 状态或失败原因 */
  note: string
}
export async function inlineImage(
  url: string,
  auth?: { apiKey?: string; baseUrl?: string },
): Promise<InlineImage> {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',')
    return {
      dataUrl: comma > 0 ? url.slice(0, comma + 1) + url.slice(comma + 1).replace(/\s+/g, '') : url,
      note: '',
    }
  }
  if (!/^https?:\/\//i.test(url)) return { dataUrl: url, note: '' }
  const notes: string[] = []
  const grab = async (target: string, headers?: Record<string, string>, label = '直连') => {
    try {
      const res = await fetch(target, { credentials: 'omit', headers })
      if (!res.ok) {
        notes.push(`${label} HTTP ${res.status}`)
        return ''
      }
      const blob = await res.blob()
      if (!blob.type.startsWith('image/')) {
        notes.push(`${label} 返回了 ${blob.type || '未知类型'} 而不是图片`)
        return ''
      }
      return await fileUrl(blob)
    } catch (e) {
      notes.push(`${label}失败（${e instanceof Error ? e.name : '网络错误'}）`)
      return ''
    }
  }
  const direct = await grab(url)
  if (direct) return { dataUrl: direct, note: '' }
  const proxyTarget = `/__rf_img?url=${encodeURIComponent(url)}`
  let proxied = await grab(proxyTarget, undefined, '本机代理')
  if (!proxied && auth?.apiKey && auth.baseUrl) {
    // 图片与接口同域且网关校验 Bearer 时，经同源代理补上鉴权再试一次
    try {
      const host = new URL(auth.baseUrl).hostname
      if (new URL(url).hostname === host)
        proxied = await grab(
          proxyTarget,
          { 'x-rf-auth-host': host, 'x-rf-auth': `Bearer ${auth.apiKey}` },
          '本机代理(带鉴权)',
        )
    } catch {}
  }
  if (proxied) return { dataUrl: proxied, note: '' }
  return { dataUrl: url, note: notes.join('；') }
}
export async function upload(file: File, hdr = false) {
  if (file.size > 32 * 1024 * 1024) throw Error('素材最大 32 MB')
  if (hdr) return fileUrl(file.slice(0, file.size, 'application/octet-stream'))
  const img = await loadImage(await fileUrl(file)),
    k = Math.min(1, 2048 / Math.max(img.width, img.height))
  const c = canvas(Math.round(img.width * k), Math.round(img.height * k))
  c.drawImage(img, 0, 0, c.canvas.width, c.canvas.height)
  return c.canvas.toDataURL('image/png')
}
export async function raster(url: string, w: number, h = w) {
  const ctx = canvas(w, h)
  ctx.drawImage(await loadImage(url), 0, 0, w, h)
  return ctx
}
export function download(url: string, name: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
}
export function zipImages(items: { url: string; name: string }[], name: string) {
  const files: Record<string, Uint8Array<ArrayBuffer>> = {}
  for (const item of items) {
    let n = item.name
    let i = 1
    while (n in files) n = `${++i}_${item.name}`
    files[n] = dataUrlToBytes(item.url).slice()
  }
  downloadBlob(new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' }), safe(name) + '.zip')
}
export function dimensions(out: Output) {
  const [x, y] = out.ratio.split(':').map(Number)
  return [Math.round((out.size * x) / Math.max(x, y)), Math.round((out.size * y) / Math.max(x, y))]
}
export function filename(p: Project, variant: string, view: string, scene: string, index: number) {
  const dict: Record<string, string> = {
    sku: p.name,
    配色: variant,
    机位: view,
    场景: scene,
    序号: String(index).padStart(3, '0'),
  }
  return (
    safe((p.output.template || '{sku}_{序号}').replace(/\{([^}]+)\}/g, (a, b) => dict[b] ?? a)) +
    '.' +
    (p.output.format === 'jpeg' ? 'jpg' : p.output.format)
  )
}
export function maskBounds(d: Uint8ClampedArray, n: number) {
  let left = n,
    right = -1,
    top = n,
    bot = -1
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = 4 * (y * n + x)
      if (d[i] | d[i + 1] | d[i + 2]) {
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bot = Math.max(bot, y)
      }
    }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bot - top + 1 }
}
export type Lines = ReturnType<Viewer['dimensions']>
function annotate(c: CanvasRenderingContext2D, lines: Lines, unit: string, x: number, y: number, w: number) {
  const t = Math.min(c.canvas.width, c.canvas.height) / 42
  c.save()
  c.font = `600 ${t}px sans-serif`
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.lineWidth = t * 0.1
  c.strokeStyle = '#009385'
  for (const l of lines) {
    const x1 = x + l.a[0] * w,
      y1 = y + l.a[1] * w,
      x2 = x + l.b[0] * w,
      y2 = y + l.b[1] * w
    if (Math.hypot(x1 - x2, y1 - y2) < t) continue
    c.beginPath()
    c.moveTo(x1, y1)
    c.lineTo(x2, y2)
    c.stroke()
    for (const [a, b] of [
      [x1, y1],
      [x2, y2],
    ]) {
      c.beginPath()
      c.arc(a, b, t * 0.19, 0, Math.PI * 2)
      c.fillStyle = '#009385'
      c.fill()
    }
    const text = `${l.axis}  ${+l.len.toFixed(2)} ${unit}`,
      cx = (x1 + x2) / 2,
      cy = (y1 + y2) / 2,
      width = c.measureText(text).width + t
    c.fillStyle = '#0f4350'
    c.fillRect(cx - width / 2, cy - t * 0.8, width, t * 1.6)
    c.fillStyle = 'white'
    c.fillText(text, cx, cy)
  }
  c.restore()
}
export async function background(ctx: CanvasRenderingContext2D, color: string, photo?: string) {
  const { width: w, height: h } = ctx.canvas
  ctx.fillStyle = color
  ctx.fillRect(0, 0, w, h)
  if (photo) {
    const img = await loadImage(photo),
      k = Math.max(w / img.width, h / img.height)
    ctx.drawImage(img, (w - img.width * k) / 2, (h - img.height * k) / 2, img.width * k, img.height * k)
  }
}
export async function finish(
  url: string,
  mask: string,
  n: number,
  frame: Frame,
  out: Output,
  brand: Brand,
  lines: Lines = [],
  generated = false,
  overlay: boolean | 'hit' = false,
) {
  const [w, h] = dimensions(out),
    ctx = canvas(w, h),
    img = await loadImage(url)
  const { light } = frame
  const bounds =
    out.trim && mask ? maskBounds((await raster(mask, n)).getImageData(0, 0, n, n).data, n) : null
  const b = bounds || { x: 0, y: 0, w: n, h: n },
    k = Math.min(w / b.w, h / b.h) * (bounds ? 1 - out.padding / 50 : 1),
    x = (w - b.w * k) / 2 - b.x * k,
    y = (h - b.h * k) / 2 - b.y * k
  if (!overlay) {
    if (generated) {
      await background(ctx, light.background, url)
      ctx.filter = `blur(${Math.max(10, w * 0.035)}px)`
      ctx.drawImage(ctx.canvas, -0.2 * w, -0.2 * h, 1.4 * w, 1.4 * h)
      ctx.filter = 'none'
    } else if (out.background !== 'transparent' || out.format === 'jpeg')
      await background(
        ctx,
        out.background === 'studio' ? light.background : out.background === 'custom' ? out.bg : '#ffffff',
        out.background === 'studio' ? light.backdrop : undefined,
      )
  }
  ctx.imageSmoothingEnabled = overlay !== 'hit'
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, x, y, n * k, n * k)
  if (!overlay) {
    if (frame.dimensions) annotate(ctx, lines, frame.unit, x, y, n * k)
    if (out.logo && brand.logo) {
      const logo = await loadImage(brand.logo)
      const a = (w * out.scale) / 100,
        b = (a * logo.height) / logo.width
      ctx.drawImage(logo, ((w - a) * out.x) / 100, ((h - b) * out.y) / 100, a, b)
    }
    if (out.mark) {
      ctx.font = `500 ${w * 0.024}px sans-serif`
      ctx.textAlign = 'left'
      ctx.shadowBlur = w * 0.005
      ctx.shadowColor = '#0008'
      ctx.fillStyle = '#ffffffdf'
      ctx.fillText(out.mark, w * 0.045, h * 0.94, w * 0.9)
    }
  }
  const data = ctx.canvas.toDataURL('image/' + (overlay ? 'png' : out.format), 0.94)
  if (data === 'data:,') throw Error('图片过大，无法编码')
  return data
}
export async function hitMap(mask: string, n: number, frame: Frame, out: Output, brand: Brand) {
  return finish(mask, mask, n, frame, out, brand, [], false, 'hit')
}
export function containedPixel(x: number, y: number, w: number, h: number, pw: number, ph: number) {
  const k = Math.min(w / pw, h / ph),
    col = Math.floor((x - (w - pw * k) / 2) / k),
    row = Math.floor((y - (h - ph * k) / 2) / k)
  return col >= 0 && row >= 0 && col < pw && row < ph ? [col, row] : undefined
}
export async function localImage(viewer: Viewer, frame: Frame, out: Output, brand: Brand) {
  const n = out.size
  return finish(
    viewer.renderChannel('beauty', n, n),
    out.trim ? viewer.renderChannel('mask', n, n) : '',
    n,
    frame,
    out,
    brand,
    frame.dimensions ? viewer.dimensions(1) : [],
  )
}
export async function analyzePhoto(url: string) {
  const n = 96,
    data = (await raster(url, n)).getImageData(0, 0, n, n).data,
    m = new Map<string, number>()
  let left = 0,
    right = 0,
    count = 0,
    sq = 0,
    delta = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue
    const [r, g, b] = data.subarray(i, i + 3),
      l = r * 0.3 + g * 0.59 + b * 0.11
    if ((i / 4) % n < n / 2) left += l
    else right += l
    count++
    sq += l * l
    delta += Math.max(r, g, b) - Math.min(r, g, b)
    const hex =
      '#' + [r, g, b].map((v) => (Math.floor(v / 24) * 24 + 12).toString(16).padStart(2, '0')).join('')
    m.set(hex, 1 + (m.get(hex) || 0))
  }
  if (!count) throw Error('参考图中未找到可见像素')
  const mean = (left + right) / count,
    std = Math.sqrt(Math.max(0, sq / count - mean * mean))
  return {
    url,
    colors: [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7)
      .map(([c]) => c),
    preset: delta / count < 24 && std > 40 ? 'brushed-steel' : std > 54 ? 'gloss-plastic' : 'matte-plastic',
    exposure: Math.max(0.5, Math.min(1.8, mean / 145)),
    angle: left > right ? -55 : 55,
    softness: std > 55 ? 2 : 5,
  }
}
export function turntableHtml(data: { name: string; frames: string[] }[]) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>RenderForge · 360°</title><style>*{box-sizing:border-box}body{margin:0;background:#eef1f6;color:#132334;font:16px system-ui;text-align:center}main{min-height:100dvh;display:grid;place-content:center;gap:12px}img{width:min(95vw,75vh);touch-action:none;cursor:grab;border-radius:18px;user-select:none}button{border:none;background:#fff;padding:11px 15px;border-radius:12px;margin:3px;cursor:pointer}button.active{background:#037b73;color:white}</style><main><b>RENDERFORGE　/　360°</b><img draggable="false" alt="产品转台"><div id="colors"></div><div><button id="spin">暂停旋转</button>　左右拖动查看</div></main><script>const data=${JSON.stringify(data).replace(/</g, '\\u003c')},img=document.querySelector('img'),colors=document.querySelector('#colors'),spin=document.querySelector('#spin');let a=0,i=0,run=true,x;function show(){const f=data[a].frames;i=(i+f.length)%f.length;img.src=f[i];[...colors.children].forEach((b,j)=>b.className=j===a?'active':'')}data.forEach((v,j)=>{let b=document.createElement('button');b.textContent=v.name;b.onclick=()=>{a=j;show()};colors.append(b)});function play(v){run=v;spin.textContent=run?'暂停旋转':'自动旋转'}img.onpointerdown=e=>{play(false);x=e.clientX;img.setPointerCapture(e.pointerId)};img.onpointermove=e=>{if(x!=null&&Math.abs(e.clientX-x)>9){i+=Math.sign(e.clientX-x);x=e.clientX;show()}};img.onlostpointercapture=()=>x=null;spin.onclick=()=>play(!run);setInterval(()=>{if(run){i++;show()}},140);show()</script></html>`
}
export const tick = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms))
