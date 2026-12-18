import {
  buildRenderPrompt,
  DEFAULT_SCENE_ANGLES,
  generateImages,
  resolutionById,
  SCENE_PRESETS,
  WHITE_BACKGROUND_PRESETS,
  type EndpointConfig,
  type Capability,
} from './provider'
import {
  type Frame,
  type Ai,
  type Project,
  type Result,
  type Shot,
  type Brand,
  type Paint,
  maskCode,
  materialText,
  sceneAngleDir,
  uid,
} from './studio'
import {
  background,
  canvas,
  finish,
  filename,
  maskBounds,
  hitMap,
  dimensions,
  inlineImage,
  loadImage,
  raster,
} from './imaging'
import type { PartInfo, Selection } from '../types'
import type { Viewer } from './viewer'
export const modes = {
  exact: ['精确产品', '保留原产品像素，只替换背景与投影'],
  enhance: ['材质增强', '固定机位，在原轮廓内增强材质'],
  creative: ['创意场景', '允许调整构图，不执行像素校验'],
  part: ['局部重绘', '仅替换选中部件在画面中的可见区域'],
  shadow: ['接触阴影', '只在产品下方合成阴影'],
}
export const presets = (a: Ai) => (a.style === 'scene' ? SCENE_PRESETS : WHITE_BACKGROUND_PRESETS)
export const sceneOf = (a: Ai) =>
  presets(a).find((p) => p.id === (a.style === 'scene' ? a.scene : a.white)) || presets(a)[0]
export const apiRefs = (level: Capability, a: Ai) =>
  level === 'L2'
    ? '外观、深度和法线图'
    : level === 'L3'
      ? '深度、法线和反照率三联图'
      : level === 'L4'
        ? '外观图' + (a.mode === 'creative' ? '' : '和透明编辑蒙版')
        : 'L2 外观、深度、法线 / L3 深度、法线、反照率三联图 / L4 外观图' +
          (a.mode === 'creative' ? '' : '及透明编辑蒙版')
export function promptFor(
  ai: Ai,
  frame: Frame,
  parts: PartInfo[],
  selected: Selection[],
  dominant?: string,
  opts?: { sceneAngle?: boolean },
) {
  const scene = sceneOf(ai),
    target = [...new Set(selected.map((s) => parts.find((p) => p.id === s.partId)?.name))].join('、')
  const env = [scene.description, ai.description].filter(Boolean).join('。')
  if (ai.mode === 'part')
    return [
      ai.override.trim() ||
        `对当前产品图进行局部修图，目标部件：${target}。原始外观参考：${materialText(parts, frame, selected, dominant)}。${env}。`,
      `仅改变所选 ${target} 的颜色、表面或质感，以用户要求为准。保持原始构图、几何形状和所有未选区域。`,
      ai.extra,
    ]
      .filter(Boolean)
      .join('\n')
  let prompt =
    ai.override.trim() ||
    buildRenderPrompt(
      materialText(parts, frame, selected, dominant),
      ai.style,
      env,
      target,
      env,
      resolutionById(ai.resolution).promptHint,
    )
  if (ai.mode !== 'creative')
    prompt =
      prompt.replace(/根据真实使用场景安排机位[^；]+；/g, '').replace('视角调整仅限机位与构图，', '') +
      '严格锁定输入图像的机位、焦距、位置和轮廓，产品边缘和孔位逐像素对齐。场景只替换原背景，不改动产品形状与位置。'
  // 场景自动多角度：参考图已由 3D 视口按该场景的适配机位渲染，提示词应让模型沿用该角度，
  // 而不是再按「自由取景」重新想象机位（那会退回 CAD 展示视角或把产品画歪）
  if (opts?.sceneAngle)
    prompt = prompt.replace(
      /根据真实使用场景安排机位[^；]+；/g,
      '本次参考图已按该场景的适配机位渲染，请沿用参考图的观察方向、机位与产品朝向，仅允许为构图做极小的调整，不要旋转到其他视角；',
    )
  return [prompt, modes[ai.mode][1] + '。', ai.extra].filter(Boolean).join('\n')
}
export type Job = {
  id: string
  kind: 'local' | 'ai'
  variant: string
  paint: Paint
  shot: Shot
  ai: Ai
  scene: string
  light: Frame['light']
  state: '等待' | '执行中' | '完成' | '失败' | '已取消'
  error?: string
  ids?: string[]
  /** 该任务机位来自场景预设的自动适配角度（而非用户手选 CAD 机位） */
  autoAngle?: boolean
}
/** 场景是否启用自动适配多角度：实景摄影 + 非局部重绘 + 开关未显式关闭。
 * 旧项目没有 sceneAngles 字段时按开启处理（缺省开启）；白底、局部重绘、本地渲染不走这里。 */
export const autoSceneAngles = (p: Project, kind: Job['kind'] = 'ai') =>
  kind === 'ai' && p.ai.style === 'scene' && p.ai.mode !== 'part' && p.ai.sceneAngles !== false
/** 按场景预设生成适配机位（每个场景多个角度，供 3D 视口渲染参考图与 AI 出图）。 */
export function sceneAngleShots(p: Project, sceneId: string): Shot[] {
  const preset = SCENE_PRESETS.find((t) => t.id === sceneId)
  const angles = preset?.angles?.length ? preset.angles : DEFAULT_SCENE_ANGLES
  return angles.map((a) => ({
    id: `scene-angle-${sceneId}-${a.id}`,
    label: a.label,
    dir: sceneAngleDir(p.frame, a.yaw, a.pitch),
  }))
}
export function makeJobs(
  p: Project,
  kind: Job['kind'],
  variants: string[],
  shots: Shot[],
  scenes: string[],
  lights: Frame['light'][],
) {
  const jobs: Job[] = []
  const auto = autoSceneAngles(p, kind)
  for (const v of variants) {
    const variant = p.variants.find((t) => t.id === v)
    if (auto) {
      // 自动多角度：每个场景替代手动机位，按场景预设的一组适配角度逐一出图
      for (const scene of scenes) {
        const ai = { ...p.ai, [p.ai.style === 'scene' ? 'scene' : 'white']: scene }
        const angleShots = sceneAngleShots(p, scene)
        for (const shot of angleShots)
          for (const light of lights)
            jobs.push({
              id: uid(),
              kind,
              variant: variant?.name || '当前配色',
              paint: variant?.paint || p.frame.paint,
              shot,
              ai,
              light,
              scene: sceneOf(ai).label,
              state: '等待',
              autoAngle: true,
            })
      }
      continue
    }
    for (const shot of shots)
      for (const scene of scenes)
        for (const light of lights) {
          const ai = { ...p.ai, [p.ai.style === 'scene' ? 'scene' : 'white']: scene }
          jobs.push({
            id: uid(),
            kind,
            variant: variant?.name || '当前配色',
            paint: variant?.paint || p.frame.paint,
            shot,
            ai,
            light,
            scene: kind === 'local' ? light.name : sceneOf(ai).label,
            state: '等待',
          })
        }
  }
  return jobs
}
export function regions(mode: Ai['mode'], mask: Uint8ClampedArray, n: number, targets: number[]) {
  const bounds = maskBounds(mask, n)
  if (!bounds && mode !== 'creative') throw Error('画面内没有实体轮廓，请显示实体或重新取景')
  const active = new Uint8Array(n * n),
    ids = new Set(targets),
    b = bounds!
  let count = 0
  for (let i = 0; i < n * n; i++) {
    const k = i * 4,
      id = (mask[k] << 16) + (mask[k + 1] << 8) + mask[k + 2],
      x = i % n,
      y = Math.floor(i / n)
    const allow =
      mode === 'exact'
        ? !id
        : mode === 'enhance'
          ? !!id
          : mode === 'part'
            ? ids.has(id)
            : mode === 'shadow'
              ? !id &&
                y > b.y + b.h * 0.68 &&
                y < b.y + b.h + n * 0.12 &&
                x > b.x - n * 0.12 &&
                x < b.x + b.w + n * 0.12
              : true
    if (allow) {
      active[i] = 1
      count++
    }
  }
  if (!count) throw Error('可编辑区域为空，请检查选中部件、遮挡和机位')
  return active
}
function compare(
  mask: Uint8ClampedArray,
  origin: Uint8ClampedArray,
  result: Uint8ClampedArray,
  output: Uint8ClampedArray,
  n: number,
) {
  const edges = canvas(n),
    ink = edges.createImageData(n, n)
  let drift = 0,
    valid = 0,
    total = 0,
    strong = 0
  const inside = (i: number) => mask[i] | mask[i + 1] | mask[i + 2]
  for (let k = 0; k < mask.length; k += 4) {
    if (!inside(k)) continue
    for (let j = 0; j < 3; j++) drift += Math.abs(origin[k + j] - output[k + j])
    valid++
    if (inside(k - 4) && inside(k + 4) && inside(k - 4 * n) && inside(k + 4 * n)) continue
    total++
    ink.data.set([0, 245, 204, 255], k)
    const r = Math.max(2, Math.floor(n / 320)) * 4
    if (
      [k - r, k + r, k - r * n, k + r * n].some(
        (p) =>
          Math.abs(result[p] - result[k]) +
            Math.abs(result[p + 1] - result[k + 1]) +
            Math.abs(result[p + 2] - result[k + 2]) >
          48,
      )
    )
      strong++
  }
  edges.putImageData(ink, 0, 0)
  const dist = Math.round(drift / (valid * 3 || 1)),
    edge = Math.round((100 * strong) / (total || 1))
  return {
    mask: edges.canvas.toDataURL(),
    note: `成片主体平均 RGB 偏差 ${dist}/255 · 生成图原轮廓附近有对比度的边缘 ${edge}%${edge < 65 || dist > 40 ? ' · 建议复核' : ''}（估算，非几何认证）`,
  }
}
export async function renderJob(
  viewer: Viewer,
  p: Project,
  job: Job,
  parts: PartInfo[],
  selected: Selection[],
  brand: Brand,
  cfg: EndpointConfig,
  level: Capability,
  index: number,
  signal: AbortSignal,
) {
  const frame = { ...p.frame, paint: job.paint, light: job.light, view: job.shot.label }
  viewer.applyFrame(frame)
  frame.camera = viewer.move(job.shot)
  if (frame.camera.up && frame.camera.up.some((n, i) => n !== frame.up[i])) {
    frame.up = frame.camera.up
    viewer.applyFrame(frame)
  }
  await viewer.waitTextures()
  signal.throwIfAborted()
  const { output, files } = p,
    ai = job.ai
  const name = filename(p, job.variant, frame.view, job.scene, index)
  const targets = [...new Set(selected.map((s) => s.partId))]
  const base = {
    id: uid(),
    frame,
    partIds: Object.fromEntries(parts.map((t) => [maskCode(t.meshIndex), t.id])),
    partNames: Object.fromEntries(parts.map((t) => [maskCode(t.meshIndex), t.name])),
    sourceCount: files.length,
    sources: files.map((t) => t.name),
    ai,
    output,
    name,
    targets,
    when: Date.now(),
    fixed: ai.mode !== 'creative',
  }
  if (job.kind === 'local') {
    const n = output.size,
      mask = viewer.renderChannel('mask', n, n),
      beauty = viewer.renderChannel('beauty', n, n)
    const url = await finish(
      beauty,
      mask,
      n,
      frame,
      output,
      brand,
      frame.dimensions ? viewer.dimensions(1) : [],
    )
    return [
      {
        ...base,
        url,
        hitMap: await hitMap(mask, n, frame, output, brand),
        prompt: '',
        note: `本地渲染 · ${job.variant} · ${frame.light.name}`,
        fixed: true,
      },
    ] as Result[]
  }
  const n = resolutionById(ai.resolution).captureSize
  const mask = viewer.renderChannel('mask', n, n),
    beauty = viewer.renderChannel('beauty', n, n),
    ctx = canvas(n)
  // 场景图参考底统一用中性浅灰，避免用户选的暗调/彩色影棚底被模型当成要保留的背景
  if (ai.style === 'scene') await background(ctx, '#f2f3f5')
  else await background(ctx, frame.light.background, frame.light.backdrop)
  ctx.drawImage(await loadImage(beauty), 0, 0)
  const source = ctx.canvas.toDataURL(),
    pixels = ctx.getImageData(0, 0, n, n).data,
    ids = (await raster(mask, n)).getImageData(0, 0, n, n).data
  const active = regions(
      ai.mode,
      ids,
      n,
      parts.filter((t) => targets.includes(t.id)).map((t) => maskCode(t.meshIndex)),
    ),
    edit = canvas(n),
    alpha = edit.createImageData(n, n)
  for (let i = 0; i < active.length; i++) alpha.data[i * 4 + 3] = active[i] ? 0 : 255
  edit.putImageData(alpha, 0, 0)
  const prompt = promptFor(ai, frame, parts, selected, viewer.dominant(), {
    sceneAngle: !!job.autoAngle,
  })
  const images =
    level === 'L4'
      ? { beauty: source }
      : {
          beauty: source,
          depth: viewer.renderChannel('depth', n, n),
          normal: viewer.renderChannel('normal', n, n),
          albedo: level === 'L3' ? viewer.renderChannel('albedo', n, n) : undefined,
        }
  signal.throwIfAborted()
  const replies = await generateImages(cfg, level, {
    images,
    prompt,
    editMask: level === 'L4' && base.fixed ? edit.canvas.toDataURL() : undefined,
    signal,
    resolution: ai.resolution,
  })
  const results: Result[] = []
  const out = { ...output, trim: base.fixed && output.trim }
  const lines = base.fixed && frame.dimensions ? viewer.dimensions(1) : []
  const before = await finish(source, mask, n, frame, out, brand, lines, true),
    map = base.fixed ? await hitMap(mask, n, frame, out, brand) : undefined
  for (const [i, item] of replies.entries()) {
    signal.throwIfAborted()
    const inline = await inlineImage(item.dataUrl, { apiKey: cfg.apiKey, baseUrl: cfg.baseUrl })
    let img: HTMLImageElement
    try {
      img = await loadImage(inline.dataUrl)
    } catch {
      if (/^https?:\/\//i.test(item.dataUrl)) {
        let shown = item.dataUrl
        try {
          const u = new URL(item.dataUrl)
          shown = u.origin + u.pathname
        } catch {}
        throw Error(
          `生成服务返回了图片外链（${shown}），无法读取并合成。` +
            `${inline.note ? `诊断：${inline.note}。` : ''}` +
            `请让网关改为返回 b64_json，或换用返回 base64 的模型 / 通道；也可以把这条链接发我排查。`,
        )
      }
      throw Error('生成服务返回的图片 base64 无法解码（可能被截断或已损坏），请重试或换个模型。')
    }
    const work = canvas(n)
    work.drawImage(img, 0, 0, n, n)
    const pix = work.getImageData(0, 0, n, n)
    let contour: string | undefined
    let message = '自由构图，不做轮廓校验'
    if (base.fixed) {
      const raw = pix.data.slice(),
        boundsForShadow = maskBounds(ids, n)!
      for (let j = 0; j < active.length; j++) {
        const k = j * 4
        if (!active[j]) {
          for (let q = k; q < k + 4; q++) pix.data[q] = pixels[q]
          // 精确产品模式的产品轮廓 1px 柔和过渡：与 AI 背景边缘做半透明混合，减轻抠图贴纸感
          if (ai.mode === 'exact') {
            const x = j % n,
              y = (j - x) / n,
              rim =
                (x > 0 && active[j - 1]) ||
                (x < n - 1 && active[j + 1]) ||
                (y > 0 && active[j - n]) ||
                (y < n - 1 && active[j + n])
            if (rim)
              for (let c = k; c < k + 3; c++)
                pix.data[c] = Math.round(pixels[c] * 0.55 + raw[c] * 0.45)
          }
        } else if (ai.mode === 'shadow') {
          const x = j % n,
            y = Math.floor(j / n),
            b = boundsForShadow
          const feather = Math.min(
            1,
            Math.max(
              0,
              Math.min(
                x - b.x + n * 0.12,
                b.x + b.w + n * 0.12 - x,
                y - b.y - b.h * 0.68,
                b.y + b.h + n * 0.12 - y,
              ) /
                (n * 0.045),
            ),
          )
          const l = (raw[k] + raw[k + 1] + raw[k + 2]) / 765
          for (let c = k; c < k + 3; c++) pix.data[c] = pixels[c] * (1 - (1 - l) * feather * 0.6)
          pix.data[k + 3] = 255
        }
      }
      const check = compare(ids, pixels, raw, pix.data, n)
      message = check.note
      contour = await finish(check.mask, mask, n, frame, out, brand, [], false, true)
      work.putImageData(pix, 0, 0)
    }
    const url = await finish(work.canvas.toDataURL(), mask, n, frame, out, brand, lines, true)
    results.push({
      ...base,
      id: uid(),
      name: i ? name.replace(/\.(\w+)$/, `_${i + 1}.$1`) : name,
      url,
      before,
      hitMap: map,
      mask: contour,
      prompt,
      note: `${item.route} · ${cfg.model} · ${item.degraded ? '尺寸已降级 · ' : ''}${item.appliedSize} · 实收 ${img.width}×${img.height} · 合成 ${n}×${n} · ${message}`,
    })
  }
  return results
}

/** Work on the delivered photo, not a re-render. Reuse the original RGB bytes
 * everywhere outside the selected part, including the padded borders. */
export function compositePart(
  original: Uint8ClampedArray,
  replacement: Uint8ClampedArray,
  map: Uint8ClampedArray,
  code: number,
) {
  let count = 0
  for (let i = 0; i < map.length; i += 4) {
    if (code && ((map[i] << 16) | (map[i + 1] << 8) | map[i + 2]) === code) {
      original[i] = replacement[i]
      original[i + 1] = replacement[i + 1]
      original[i + 2] = replacement[i + 2]
      count++
    }
  }
  return count
}
export async function retouchPhoto(
  r: Result,
  code: number,
  partName: string,
  description: string,
  cfg: EndpointConfig,
  level: Capability,
  signal: AbortSignal,
): Promise<Result[]> {
  if (!r.hitMap || !code || !r.fixed) throw Error('这张图片没有可用的部件映射')
  const [w, h] = dimensions(r.output),
    n = resolutionById(r.ai.resolution).captureSize,
    k = n / Math.max(w, h),
    a = Math.round(w * k),
    b = Math.round(h * k),
    x = Math.floor((n - a) / 2),
    y = Math.floor((n - b) / 2)
  const original = await raster(r.url, w, h),
    map = (await raster(r.hitMap, w, h)).getImageData(0, 0, w, h).data
  const photo = canvas(n)
  photo.fillStyle = '#fff'
  photo.fillRect(0, 0, n, n)
  photo.drawImage(original.canvas, x, y, a, b)
  const edit = canvas(n)
  edit.fillStyle = '#000'
  edit.fillRect(0, 0, n, n)
  edit.imageSmoothingEnabled = false
  edit.drawImage(await loadImage(r.hitMap), x, y, a, b)
  const alpha = edit.getImageData(0, 0, n, n)
  const active = regions('part', alpha.data, n, [code])
  for (let i = 0; i < active.length; i++) alpha.data[i * 4 + 3] = active[i] ? 0 : 255
  edit.putImageData(alpha, 0, 0)
  const prompt = `对这张图片做局部修图。仅重绘可见的「${partName}」，具体修改：${description}。锁定图像比例、位置和构图。保留边缘、孔位、背景和其他零件。保持原图的留白。`
  signal.throwIfAborted()
  const images = await generateImages(cfg, level, {
    images: { beauty: photo.canvas.toDataURL() },
    photoEdit: true,
    editMask: level === 'L4' ? edit.canvas.toDataURL() : undefined,
    signal,
    prompt,
    resolution: r.ai.resolution,
  })
  const results: Result[] = []
  for (const [i, item] of images.entries()) {
    signal.throwIfAborted()
    const img = await loadImage(item.dataUrl),
      work = canvas(w, h)
    work.drawImage(
      img,
      (x * img.width) / n,
      (y * img.height) / n,
      (a * img.width) / n,
      (b * img.height) / n,
      0,
      0,
      w,
      h,
    )
    const pix = original.getImageData(0, 0, w, h),
      count = compositePart(pix.data, work.getImageData(0, 0, w, h).data, map, code)
    if (!count) throw Error('所选部件在当前成片中不可见')
    work.putImageData(pix, 0, 0)
    const name = r.name.replace(/\.[^.]+$/, '') + `_重绘${i + 1}.png`
    const targets = r.partIds?.[code] ? [r.partIds[code]] : []
    results.push({
      ...r,
      id: uid(),
      when: Date.now(),
      targets,
      ai: { ...r.ai, mode: 'part', extra: description, override: '' },
      output: { ...r.output, format: 'png' },
      url: work.canvas.toDataURL(),
      before: r.url,
      name,
      prompt,
      note: `成片局部重绘 · ${partName} · ${item.route} · ${cfg.model} · 选区 ${count.toLocaleString()} 像素 · 实收 ${img.width}×${img.height}`,
    })
  }
  return results
}
