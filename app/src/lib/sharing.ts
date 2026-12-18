import threeSource from '../../node_modules/three/build/three.module.min.js?raw'
import license from '../../node_modules/three/LICENSE?raw'
import controls from 'three/examples/jsm/controls/OrbitControls.js?raw'
import environment from 'three/examples/jsm/environments/RoomEnvironment.js?raw'
import runtime from './shareViewer.js?raw'
import type { ParsedModel } from './parseCad'
import type { Viewer } from './viewer'
import { type Project, shareVariants, surface } from './studio'

// Ship a standalone page. Only visible tessellated surfaces are shared, no B-rep,
// endpoint credentials, scene history, reference photos or source model files.
function base64(bytes: Uint8Array) {
  let result = ''
  for (let i = 0; i < bytes.length; i += 24576)
    result += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)))
  return result
}
const moduleUrl = (text: string) => 'data:text/javascript;base64,' + base64(new TextEncoder().encode(text))
const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')
export function sharePage(v: Viewer, model: ParsedModel, p: Project, all: boolean) {
  const { frame } = p
  const parts = model.data.parts.filter((t) => t.triCount && !frame.hidden.includes(t.id))
  if (!parts.length) throw Error('没有可展示的三角面')
  const meshes = parts.map((t) => {
    const g = model.geometryByPart.get(t.id)!
    return {
      p: base64(new Uint8Array(g.position.buffer, g.position.byteOffset, g.position.byteLength)),
      n: base64(new Uint8Array(g.normal.buffer, g.normal.byteOffset, g.normal.byteLength)),
    }
  })
  const variants = shareVariants(p, all).map((variant) => {
    v.applyFrame({ ...frame, paint: variant.paint })
    return {
      name: variant.name,
      finishes: parts.map((t) => {
        const f = surface(t, variant.paint)
        return {
          color: base64(v.shareColors(t.id)),
          metalness: f.metalness,
          roughness: f.roughness,
          glass: f.id.includes('glass'),
        }
      }),
    }
  })
  const data = {
    meshes,
    variants,
    name: p.name,
    up: frame.up,
    camera: v.getCameraState(),
    bg: frame.light.background,
  }
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>RenderForge · 交互展厅</title>
 <!-- ${license} -->
 <style>*{box-sizing:border-box}body{margin:0;color:#18283f;font:15px system-ui}canvas{width:100%;height:100%;position:fixed;inset:0;touch-action:none;cursor:grab}canvas:active{cursor:grabbing}header,footer{position:fixed;z-index:1;left:50%;transform:translateX(-50%);background:#ffffffed;box-shadow:0 6px 32px #18283f18;border:1px solid #18283f14;border-radius:18px;text-align:center;max-width:95%;width:max-content;padding:12px 20px}header{top:18px;max-height:20vh;overflow:auto;overflow-wrap:anywhere}small{color:#0c8379;font-weight:700;letter-spacing:.12em;margin-right:16px}footer{bottom:20px;max-height:30vh;overflow:auto}button{padding:9px 14px;background:#f1f5f8;color:inherit;border:0;border-radius:9px;margin:3px;cursor:pointer;font-size:14px}button.active{background:#067d72;color:white}p{margin:6px 0 1px;font-size:12px;color:#63758a}</style>
 <header><small>RENDERFORGE</small><b></b></header><canvas></canvas><footer><div id="variants"></div><button id="reset">复位</button><button id="spin">自动旋转</button><p id="status">正在打开三维展厅…</p></footer>
 <script type="importmap">${json({ imports: { three: moduleUrl(threeSource), controls: moduleUrl(controls), environment: moduleUrl(environment) } })}</script>
 <script type="application/json" id="product">${json(data)}</script><script type="module">${runtime}</script></html>`
}
