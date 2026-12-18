import { describe, expect, it } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { type PartInfo, type Selection } from '../../types'
import { type ParsedModel } from '../parseCad'
import {
  alter,
  composeModels,
  defaults,
  dominantPixel,
  emptyPaint,
  interpret,
  lights,
  maskCode,
  maskHex,
  materialText,
  newProject,
  sceneAngleDir,
  selectionForMode,
  selectionLabel,
  setBasis,
  shareVariants,
  views,
  whole,
} from '../studio'
import { SCENE_PRESETS, DEFAULT_SCENE_ANGLES } from '../provider'
import { autoSceneAngles, compositePart, makeJobs, promptFor, regions, sceneAngleShots } from '../renderJobs'
import { containedPixel, dimensions, filename, maskBounds, turntableHtml } from '../imaging'
import { type ConditionPackInput, buildConditionPack, CONDITION_PACK_CHANNELS } from '../exportPack'
import { PNG_1PX_DATA_URL } from './helpers/env'

function part(name: string, index = 0): PartInfo {
  return {
    id: `p${index}`,
    name,
    kind: 'solid',
    meshIndex: index,
    faceStart: index,
    faceCount: 1,
    edgeCount: 3,
    vertexCount: 3,
    triStart: index,
    triCount: 1,
    visible: true,
    color: '#888899',
  }
}
function project() {
  return newProject({ name: 'Sample.stp' } as File, 'sku')
}
const rgba = (code: number, alpha = 255) => [code >> 16, (code >> 8) & 255, code & 255, alpha]

describe('切换选择模式与选区范围', () => {
  const base = { ...part('底座', 6), faceCount: 3 }
  const top: Selection = { kind: 'face', partId: base.id, faceIndex: 7, faceIndices: [7] }
  const smooth: Selection = { ...top, faceIndices: [6, 7, 8] }
  const treePart = whole({ ...base, kind: 'surface' })

  it('切到面时去掉实体和部件树的整件选择，保留兼容的面', () => {
    expect(selectionForMode([whole(base)], 'face', false)).toEqual([])
    expect(selectionForMode([treePart, top], 'face', false)).toEqual([top])
    expect(selectionForMode([treePart, top], 'solid', false)).toEqual([treePart])
  })
  it('退出平滑连选时只给原来点击的面着色', () => {
    expect(selectionForMode([smooth], 'face', true)).toEqual([smooth])
    const selected = selectionForMode([whole(base), smooth], 'face', false)
    expect(selected).toEqual([top])
    const paint = alter(emptyPaint(), selected, { color: '#31bdb2' })
    expect(paint.surfaces).toEqual({})
    expect(Object.keys(paint.details)).toEqual(['p6:f7'])
    expect(smooth.faceIndices).toEqual([6, 7, 8])
  })
  it('显示部件内从 1 开始的面编号，多选时只计不重复的 CAD 面', () => {
    expect(selectionLabel([top], base)).toBe('面 #2')
    expect(selectionLabel([smooth], base)).toBe('3 个面')
    expect(selectionLabel([smooth, top], base)).toBe('3 个面')
    expect(selectionLabel([treePart], base)).toBe('整件')
    expect(selectionLabel([top, treePart], base)).toContain('含整件')
  })
})

describe('部件、材质与本地指令', () => {
  const parts = [part('bolt_1 · 1'), part('bolt_1 · 2', 1), part('外壳', 2)]
  it('按同类中文名称匹配实例，保留金属度默认值', () => {
    const cmd = interpret('把所有螺丝改成银色拉丝不锈钢', parts, [])
    expect(cmd.targets).toEqual(parts.slice(0, 2).map(whole))
    expect(cmd.patch).toMatchObject({ color: '#bfc7d0', preset: 'brushed-steel' })
  })
  it('显式选择优先，不把未知目标扩大为整机', () => {
    const selected = [whole(parts[2])]
    expect(interpret('隐藏选中部件', parts, selected)).toMatchObject({ targets: selected, visible: false })
    expect(interpret('把外壳改成深蓝色', parts, []).patch.color).toBe('#1c3966')
    expect(() => interpret('把不存在的轮胎涂黑', parts, [])).toThrow(/未找到/)
  })
  it('相近部件名按最长匹配，同时保留分开指定的名称和同名实例', () => {
    const lamp = [part('灯罩'), part('灯罩下沿', 1), part('灯罩上沿', 2)]
    expect(interpret('把灯罩下沿改成 #fa1234', lamp, []).targets).toEqual([whole(lamp[1])])
    expect(interpret('隐藏灯罩和灯罩上沿', lamp, []).targets).toEqual([whole(lamp[0]), whole(lamp[2])])
    expect(interpret('显示灯罩下沿', [...lamp, part('灯罩下沿', 3)], []).targets).toHaveLength(2)
  })
  it('颜色只从操作内容提取，黄铜、紫铜和部件名中的颜色字不误改底色', () => {
    const lamp = [part('红色灯座')]
    const cmd = interpret('红色灯座换成黄铜', lamp, [])
    expect(cmd.patch.preset).toBe('brass')
    expect(cmd.patch.color).toBeUndefined()
    expect(interpret('外壳换成紫铜', parts, []).patch.color).toBeUndefined()
    expect(interpret('外壳换成金色金属漆', parts, []).patch).toMatchObject({
      color: '#d0a455',
      preset: 'metallic-paint',
    })
  })
  it('选择局部特征时允许改色，应用整件材质时给出操作指引', () => {
    const face: Selection = { kind: 'face', partId: 'p0', faceIndex: 0, faceIndices: [0] }
    expect(() => interpret('把所选改成黄铜', parts, [face])).toThrow(/整件/)
    expect(interpret('把选中面改成红色', parts, [face]).patch.color).toBe('#d53635')
  })
  it('转台和三维网页都只导出一份当前已存配色，未保存的改动另列', () => {
    const p = project()
    p.variants = [
      { id: 'a', name: '海蓝', paint: p.frame.paint },
      { id: 'b', name: '石灰', paint: emptyPaint() },
    ]
    expect(shareVariants(p, true).map((v) => v.name)).toEqual(['海蓝', '石灰'])
    expect(shareVariants(p, false).map((v) => v.name)).toEqual(['海蓝'])
    p.frame.paint = alter(p.frame.paint, [whole(parts[0])], { color: '#000033' })
    expect(shareVariants(p, true).map((v) => v.name)).toEqual(['当前配色', '海蓝', '石灰'])
  })
  it('独立记录平滑面中的每个原生面，整件复原只移除该件的细节', () => {
    const cluster: Selection = { kind: 'face', partId: 'p0', faceIndex: 1, faceIndices: [1, 5, 7] }
    const painted = alter(emptyPaint(), [cluster, whole(parts[1])], { color: '#234363' })
    const updated = alter(painted, [whole(parts[0])], { color: '#f1b32c' })
    expect(Object.keys(updated.details)).toEqual(['p0:f1', 'p0:f5', 'p0:f7'])
    expect(painted.surfaces.p0).toBeUndefined()
    expect(alter(updated, [whole(parts[0])], null)).toEqual({
      surfaces: { p1: { color: '#234363' } },
      details: {},
    })
  })
  it('把当前材质、局部纹理和像素主色传给提示词，忽略隐藏件', () => {
    const f = defaults()
    f.hidden = ['p2']
    f.paint.surfaces = {
      p0: { preset: 'wood', texture: 'data:image/png;base64,AA==' },
      p1: { preset: 'glass', roughness: 0.12 },
    }
    const text = materialText(parts, f, [whole(parts[1])], '#aaaaaa')
    expect(text).toContain('可见主色 #aaaaaa')
    expect(text).toContain('玻璃')
    expect(text).toContain('粗糙度 0.12')
    expect(text).toContain('木纹')
    expect(text).toContain('使用实拍纹理')
    expect(text).not.toContain('外壳')
  })
  it('局部重绘允许改色，保留用户追加要求', () => {
    const prompt = promptFor({ ...project().ai, mode: 'part', extra: '改为红色' }, defaults(), parts, [
      whole(parts[2]),
    ])
    expect(prompt).toContain('仅改变所选 外壳')
    expect(prompt).toContain('改为红色')
  })
  it('实景摄影模式按场景生成：精确产品锁机位但保留形体约束，创意场景允许换机位', () => {
    const exact = promptFor(
      { ...project().ai, style: 'scene', mode: 'exact', scene: 'living-room' },
      defaults(),
      parts,
      [whole(parts[2])],
    )
    expect(exact).not.toContain('根据真实使用场景安排机位')
    expect(exact).not.toContain('视角调整仅限机位与构图')
    expect(exact).toContain('产品形体、比例与细节不得改变')
    expect(exact).toContain('全部替换为上述场景')
    expect(exact).toContain('严格锁定输入图像的机位')
    const creative = promptFor(
      { ...project().ai, style: 'scene', mode: 'creative', scene: 'living-room' },
      defaults(),
      parts,
      [],
    )
    expect(creative).toContain('不必照搬参考图的三维展示角度')
    expect(creative).not.toContain('严格锁定输入图像的机位')
  })
  it('正面与原上方向重合时仍可生成一组有限且正交的轴', () => {
    const f = defaults(),
      basis = setBasis(f, [0, 1, 0], 'front')
    expect(basis.up).toEqual([0, 0, 1])
    expect(views({ ...f, ...basis }).find((v) => v.id === 'front')?.dir).toEqual(basis.front)
  })
  it('组合导入同步平移表面、边、顶点并重排原生编号，保留原模型', () => {
    const coords = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const m: ParsedModel = {
      data: {
        parts: [parts[0]],
        faces: [{ index: 0, localIndex: 0, partId: 'p0', triStart: 0, triCount: 1 }],
        totalTriangles: 1,
        bboxSize: [1, 1, 0],
        fileName: 'test.step',
      },
      geometryByPart: new Map([
        [
          'p0',
          {
            position: coords,
            edgePoints: coords,
            vertices: coords,
            edgeOffsets: new Uint32Array([0, 3]),
            normal: new Float32Array(9),
            triangleFace: new Int32Array([0]),
          },
        ],
      ]),
    }
    const out = composeModels(
      [m, m],
      [
        [0, 0, 0],
        [5, 1, 0],
      ],
      0,
    )
    expect(out.data.bboxSize).toEqual([6, 2, 0])
    expect(out.data.faces[1]).toMatchObject({ index: 1, localIndex: 0, partId: '1/p0', triStart: 1 })
    expect(out.data.parts[1]).toMatchObject({ meshIndex: 1, faceStart: 1, triStart: 1 })
    const geo = out.geometryByPart.get('1/p0')!
    for (const a of [geo.vertices, geo.position, geo.edgePoints])
      expect([...a.slice(0, 3)]).toEqual([5, 1, 0])
    expect(coords[0]).toBe(0)
  })
})

describe('颜色遮罩、像素保护和成片点选', () => {
  const one = maskCode(0),
    two = maskCode(1)
  const mask = new Uint8ClampedArray([0, one, 0, one, two, 0, 0, 0, 0].flatMap((id) => rgba(id)))
  it('24 位编号超过旧调色板仍唯一，黑色仅用于背景', () => {
    const colors = new Set(Array.from({ length: 65536 }, (_, i) => maskCode(i)))
    expect(colors.size).toBe(65536)
    expect(colors.has(0)).toBe(false)
    expect(maskHex(0)).toMatch(/^#[0-9a-f]{6}$/)
    expect(() => maskCode(0xffffff)).toThrow()
  })
  it('只统计可见像素，遮罩的最后一行和最后一列不漏算', () => {
    const values = new Uint8Array([0, 0x001234, 0, 0x001234, 0xbbbbbb, 0, 0, 0, 0].flatMap((id) => rgba(id)))
    expect(dominantPixel(values, new Uint8Array(mask))).toBe('#001234')
    expect(maskBounds(mask, 3)).toEqual({ x: 0, y: 0, w: 2, h: 2 })
  })
  it('精确产品、增强和重绘的可写区域符合零件边界', () => {
    expect([...regions('exact', mask, 3, [])]).toEqual([1, 0, 1, 0, 0, 1, 1, 1, 1])
    expect([...regions('enhance', mask, 3, [])]).toEqual([0, 1, 0, 1, 1, 0, 0, 0, 0])
    expect([...regions('part', mask, 3, [two])]).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0])
    expect(() => regions('part', mask, 3, [maskCode(25)])).toThrow(/可编辑区域为空/)
  })
  it('阴影仅写入靠近下沿的背景，空白画面须明确选择自由构图', () => {
    const shadow = regions('shadow', mask, 3, [])
    expect(shadow[6]).toBe(1)
    expect(shadow[0]).toBe(0)
    expect(shadow[4]).toBe(0)
    const blank = new Uint8ClampedArray(16)
    expect(() => regions('exact', blank, 2, [])).toThrow(/没有实体/)
    expect([...regions('creative', blank, 2, [])]).toEqual([1, 1, 1, 1])
  })
  it('按成片像素写回 RGB，半透明度、其他部件与背景完全保留', () => {
    const source = new Uint8ClampedArray([...rgba(0xff0000, 48), ...rgba(0x223344), ...rgba(0, 0)])
    const ids = new Uint8ClampedArray([...rgba(one), ...rgba(two), ...rgba(0)])
    const reply = new Uint8ClampedArray(12).fill(200)
    expect(compositePart(source, reply, ids, one)).toBe(1)
    expect([...source]).toEqual([200, 200, 200, 48, 34, 51, 68, 255, 0, 0, 0, 0])
    expect(compositePart(source, reply, ids, 0)).toBe(0)
  })
  it('点击等比缩放后的竖图，忽略两侧空白并拒绝越界落点', () => {
    expect(containedPixel(300, 200, 600, 400, 800, 1000)).toEqual([400, 500])
    expect(containedPixel(50, 100, 600, 400, 800, 1000)).toBeUndefined()
    expect(containedPixel(460, 200, 600, 400, 800, 1000)).toBeUndefined()
  })
})

describe('批量制作与交付', () => {
  it('按配色、机位、灯光生成独立的任务组合', () => {
    const p = project()
    p.variants = [{ id: 'blue', name: '蓝色', paint: emptyPaint() }]
    const list = makeJobs(
      p,
      'local',
      ['current', 'blue'],
      views(p.frame).slice(0, 3),
      [''],
      lights.slice(0, 2),
    )
    expect(list).toHaveLength(12)
    expect(new Set(list.map((j) => j.id)).size).toBe(12)
    expect(list[6].variant).toBe('蓝色')
    expect(list.at(-1)?.scene).toBe(lights[1].name)
  })
  it('以长边决定尺寸，清理文件名并保留序号与格式', () => {
    const p = project()
    p.output = {
      ...p.output,
      ratio: '4:5',
      size: 1536,
      format: 'jpeg',
      template: '{sku}_{配色}_{机位}_{场景}_{序号}',
    }
    expect(dimensions(p.output)).toEqual([1229, 1536])
    expect(filename(p, '蓝/白', '顶视', '摄影棚', 7)).toBe('Sample_蓝_白_顶视_摄影棚_007.jpg')
  })
  it('独立转台保留配色名称，内嵌数据不会提前结束脚本', () => {
    const html = turntableHtml([{ name: '样例</script>', frames: [PNG_1PX_DATA_URL] }])
    expect(html).toContain('样例\\u003c/script>')
    expect(html).toContain(PNG_1PX_DATA_URL)
  })
  const pack: ConditionPackInput = {
    fileName: 'one.step',
    snapshot: { id: 'snap', scene: { view: 'top' } },
    cameraLabel: '顶视',
    canvasWidth: 1,
    canvasHeight: 1,
    camera: { position: [0, 2, 0], target: [0, 0, 0], near: 0.1, far: 100, fov: 20 },
    parts: [part('主体')],
    bboxSize: [1, 1, 1],
    faceCount: 1,
    triangles: 1,
    channels: Object.fromEntries(CONDITION_PACK_CHANNELS.map((id) => [id, PNG_1PX_DATA_URL])),
  }
  it('已冻结快照只接收完整的同尺寸通道', () => {
    expect(() => buildConditionPack({ ...pack, canvasWidth: 2 })).toThrow(/尺寸不一致/)
    expect(() => buildConditionPack({ ...pack, channels: { ...pack.channels, edge: undefined } })).toThrow(
      /不完整/,
    )
  })
  it('真实压缩包保存部件编号色与快照标识', async () => {
    const result = buildConditionPack(pack)
    const files = unzipSync(new Uint8Array(await result.blob.arrayBuffer()))
    const meta = JSON.parse(strFromU8(files['metadata.json']))
    expect(result.included).toHaveLength(6)
    expect(meta.snapshot).toEqual(pack.snapshot)
    expect(JSON.stringify(meta)).toContain(maskHex(0))
  })
})

describe('实景摄影自动多角度', () => {
  it('场景角度按模型正面/上方基换算，0/0 正对正面，90° 俯仰朝上', () => {
    const f = defaults()
    const z = sceneAngleDir(f, 0, 0)
    expect(z[0]).toBeCloseTo(0)
    expect(z[1]).toBeCloseTo(0)
    expect(z[2]).toBeCloseTo(1)
    const top = sceneAngleDir(f, 0, 90)
    expect(top[1]).toBeCloseTo(1)
    const right = sceneAngleDir(f, 90, 0)
    expect(right[0]).toBeCloseTo(1)
    const low = sceneAngleDir(f, 0, -30)
    expect(low[1]).toBeLessThan(0)
  })
  it('每个场景预设都给出多个不同标签与方向的适配机位，未知场景走兜底', () => {
    const p = project()
    for (const preset of SCENE_PRESETS) {
      const shots = sceneAngleShots(p, preset.id)
      expect(shots.length).toBeGreaterThanOrEqual(3)
      expect(new Set(shots.map((t) => t.label)).size).toBe(shots.length)
      const dirs = shots.map((t) => t.dir!.map((n) => n.toFixed(3)).join(','))
      expect(new Set(dirs).size).toBe(dirs.length)
      expect(shots.every((t) => t.label && t.dir)).toBe(true)
    }
    expect(sceneAngleShots(p, 'unknown')).toHaveLength(DEFAULT_SCENE_ANGLES.length)
  })
  it('实景摄影 + 创意/精确模式默认按场景角度逐一出图，关闭开关或白底/局部/本地不走自动角度', () => {
    const p = project()
    p.variants = [{ id: 'blue', name: '蓝色', paint: emptyPaint() }]
    const shots = views(p.frame).slice(0, 1)
    const scenes = ['desk']
    const lights1 = [lights[0]]
    const sceneAi = { ...p.ai, style: 'scene' as const, mode: 'creative' as const, scene: 'desk' }
    expect(autoSceneAngles({ ...p, ai: sceneAi }, 'ai')).toBe(true)
    const auto = makeJobs({ ...p, ai: sceneAi }, 'ai', ['blue'], shots, scenes, lights1)
    expect(auto).toHaveLength(3)
    expect(auto.every((j) => j.autoAngle)).toBe(true)
    expect(auto.every((j) => j.scene === '办公桌面')).toBe(true)
    expect(new Set(auto.map((j) => j.shot.label)).size).toBe(3)
    const manual = makeJobs({ ...p, ai: { ...sceneAi, sceneAngles: false } }, 'ai', ['blue'], shots, scenes, lights1)
    expect(manual).toHaveLength(1)
    expect(manual[0].autoAngle).toBeUndefined()
    const exact = makeJobs({ ...p, ai: { ...sceneAi, mode: 'exact' } }, 'ai', ['blue'], shots, scenes, lights1)
    expect(exact).toHaveLength(3)
    const part = makeJobs({ ...p, ai: { ...sceneAi, mode: 'part' } }, 'ai', ['blue'], shots, scenes, lights1)
    expect(part).toHaveLength(1)
    expect(part[0].autoAngle).toBeUndefined()
    const white = makeJobs({ ...p, ai: { ...p.ai, style: 'white-background', mode: 'creative' } }, 'ai', ['blue'], shots, scenes, lights1)
    expect(white).toHaveLength(1)
    const local = makeJobs({ ...p, ai: sceneAi }, 'local', ['blue'], shots, [''], lights1)
    expect(local).toHaveLength(1)
    expect(local[0].autoAngle).toBeUndefined()
  })
  it('场景自动角度下提示词沿用参考图机位，不再要求模型自由重新取景；精确模式仍锁机位', () => {
    const p = project()
    const partsFixture = [part('bolt_1 · 1'), part('bolt_1 · 2', 1), part('外壳', 2)]
    const creative = promptFor(
      { ...p.ai, style: 'scene', mode: 'creative', scene: 'desk' },
      defaults(),
      partsFixture,
      [],
      undefined,
      { sceneAngle: true },
    )
    expect(creative).not.toContain('不必照搬参考图的三维展示角度')
    expect(creative).toContain('沿用参考图的观察方向、机位与产品朝向')
    const exact = promptFor(
      { ...p.ai, style: 'scene', mode: 'exact', scene: 'desk' },
      defaults(),
      partsFixture,
      [],
      undefined,
      { sceneAngle: true },
    )
    expect(exact).toContain('严格锁定输入图像的机位')
    expect(exact).not.toContain('根据真实使用场景安排机位')
  })
})
