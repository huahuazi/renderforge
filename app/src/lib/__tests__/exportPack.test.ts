/**
 * 条件包（exportPack.ts）· 真打 ZIP + 真解包
 *
 * 不 mock fflate：这里要验的是「产出的字节流下游能读」，mock 掉就等于没验。
 * 每个用例都走 zipSync → unzipSync 一圈回来，再看 metadata 字段。
 */
import { describe, it, expect } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import {
  buildConditionPack,
  conditionPackFileName,
  packTimestamp,
  baseNameOf,
  dataUrlToBytes,
  CONDITION_PACK_CHANNELS,
  type ConditionPackInput,
} from '../exportPack'
import type { CameraState, ChannelId, PartInfo } from '../../types'
import { PNG_1PX_B64, PNG_1PX_DATA_URL } from './helpers/env'

const ALL_CHANNELS: Record<ChannelId, string> = {
  beauty: PNG_1PX_DATA_URL,
  depth: PNG_1PX_DATA_URL,
  normal: PNG_1PX_DATA_URL,
  mask: PNG_1PX_DATA_URL,
  albedo: PNG_1PX_DATA_URL,
  edge: PNG_1PX_DATA_URL,
}

const CAMERA: CameraState = {
  position: [1.2, 3.4, 5.6],
  target: [0, 0.1, 0],
  fov: 35,
  near: 0.1,
  far: 500,
}

const PARTS: PartInfo[] = [
  {
    id: 'p0', name: '外壳', kind: 'solid', edgeCount: 24, meshIndex: 0, faceStart: 0, faceCount: 1200,
    triStart: 0, triCount: 2400, color: '#aabbcc', visible: true, vertexCount: 800,
  },
  {
    id: 'p1', name: '垫圈', kind: 'solid', edgeCount: 12, meshIndex: 1, faceStart: 1200, faceCount: 300,
    triStart: 2400, triCount: 600, color: '#ff8800', visible: false, vertexCount: 200,
  },
]

function makeInput(patch: Partial<ConditionPackInput> = {}): ConditionPackInput {
  return {
    fileName: 'as1-oc-214.stp',
    canvasWidth: 1024,
    canvasHeight: 1024,
    camera: CAMERA,
    cameraLabel: '45° 主视',
    parts: PARTS,
    faceCount: 1500,
    triangles: 3000,
    bboxSize: [42, 18.5, 7.25],
    channels: { ...ALL_CHANNELS },
    ...patch,
  }
}

async function unzip(result: { blob: Blob }) {
  return unzipSync(new Uint8Array(await result.blob.arrayBuffer()))
}

describe('B6. metadata.json 字段完整性', () => {
  it('ZIP 里是 6 张通道图 + metadata.json，共 7 个条目', async () => {
    const files = await unzip(buildConditionPack(makeInput()))
    const names = Object.keys(files).sort()
    expect(names).toHaveLength(7)
    expect(names).toContain('metadata.json')
    for (const id of CONDITION_PACK_CHANNELS) expect(names).toContain(`${id}.png`)
  })

  it('blob 的 MIME 是 application/zip', () => {
    expect(buildConditionPack(makeInput()).blob.type).toBe('application/zip')
  })

  it('included 列出全部 6 个通道', () => {
    expect(buildConditionPack(makeInput()).included).toEqual(CONDITION_PACK_CHANNELS)
  })

  it('exportedAt 是能 Date.parse 的合法 ISO 字符串', async () => {
    const meta = JSON.parse(strFromU8((await unzip(buildConditionPack(makeInput())))['metadata.json']))
    expect(typeof meta.exportedAt).toBe('string')
    const parsed = Date.parse(meta.exportedAt)
    expect(Number.isNaN(parsed)).toBe(false)
    expect(new Date(meta.exportedAt).toISOString()).toBe(meta.exportedAt)
  })

  it('camera 记录了 position / target / fov / near / far 与机位标签', async () => {
    const meta = JSON.parse(strFromU8((await unzip(buildConditionPack(makeInput())))['metadata.json']))
    expect(meta.camera.position).toEqual(CAMERA.position)
    expect(meta.camera.target).toEqual(CAMERA.target)
    expect(meta.camera.fov).toBe(35)
    expect(meta.camera.near).toBe(0.1)
    expect(meta.camera.far).toBe(500)
    expect(meta.camera.preset).toBe('45° 主视')
  })

  it('model 统计了 parts / faces / triangles / bboxSize', async () => {
    const meta = JSON.parse(strFromU8((await unzip(buildConditionPack(makeInput())))['metadata.json']))
    expect(meta.model.parts).toBe(2)
    expect(meta.model.faces).toBe(1500)
    expect(meta.model.triangles).toBe(3000)
    expect(meta.model.bboxSize).toEqual([42, 18.5, 7.25])
  })

  it('partList 保留了每个部件的颜色 / 面数 / 三角数 / 可见性', async () => {
    const meta = JSON.parse(strFromU8((await unzip(buildConditionPack(makeInput())))['metadata.json']))
    expect(meta.model.partList).toHaveLength(2)
    expect(meta.model.partList[0]).toMatchObject({ name: '外壳', color: '#aabbcc', faceCount: 1200, triCount: 2400, visible: true })
    expect(meta.model.partList[1]).toMatchObject({ visible: false })
  })

  it('channels 每条都带 file / label / hint / usage', async () => {
    const meta = JSON.parse(strFromU8((await unzip(buildConditionPack(makeInput())))['metadata.json']))
    expect(meta.channels).toHaveLength(6)
    for (const channel of meta.channels) {
      expect(channel.file).toBe(`${channel.id}.png`)
      expect(channel.label.length).toBeGreaterThan(0)
      expect(channel.hint.length).toBeGreaterThan(0)
      expect(channel.usage.length).toBeGreaterThan(0)
    }
  })

  it('通道齐全时 missingChannels 为空数组', async () => {
    const meta = JSON.parse(strFromU8((await unzip(buildConditionPack(makeInput())))['metadata.json']))
    expect(meta.missingChannels).toEqual([])
  })

  it('canvas 尺寸与 schema 标识正确', async () => {
    const meta = JSON.parse(strFromU8((await unzip(buildConditionPack(makeInput())))['metadata.json']))
    expect(meta.canvas).toMatchObject({ width: 1024, height: 1024 })
    expect(meta.schema).toBe('renderforge.condition-pack/1')
  })

  it('打进去的 PNG 字节真是 PNG（魔数校验）', async () => {
    const files = await unzip(buildConditionPack(makeInput()))
    const png = files['beauty.png']
    expect(png.length).toBeGreaterThan(60)
    expect([png[0], png[1], png[2], png[3]]).toEqual([0x89, 0x50, 0x4e, 0x47])
  })
})

describe('B7. 缺通道行为', () => {
  it('一个通道都没有时抛错，而不是产出空包', () => {
    expect(() => buildConditionPack(makeInput({ channels: {} }))).toThrow(/还没有生成任何通道图/)
  })

  it('只有两个通道时正常打包，included 只含这两个', async () => {
    const result = buildConditionPack(makeInput({ channels: { beauty: PNG_1PX_DATA_URL, depth: PNG_1PX_DATA_URL } }))
    expect(result.included).toEqual(['beauty', 'depth'])
    const files = await unzip(result)
    expect(Object.keys(files).sort()).toEqual(['beauty.png', 'depth.png', 'metadata.json'])
  })

  it('metadata.missingChannels 精确列出缺的四个通道', async () => {
    const result = buildConditionPack(makeInput({ channels: { beauty: PNG_1PX_DATA_URL, depth: PNG_1PX_DATA_URL } }))
    const meta = JSON.parse(strFromU8((await unzip(result))['metadata.json']))
    expect(meta.missingChannels).toEqual(['normal', 'mask', 'albedo', 'edge'])
  })

  it('缺的通道不会在 ZIP 里留空文件', async () => {
    const files = await unzip(buildConditionPack(makeInput({ channels: { beauty: PNG_1PX_DATA_URL } })))
    expect(Object.keys(files)).not.toContain('normal.png')
  })

  it('非法 dataURL 直接抛错，不把坏文件塞进包里', () => {
    expect(() => buildConditionPack(makeInput({ channels: { beauty: 'not-a-data-url' } }))).toThrow(/dataURL/)
  })

  it('0 字节载荷的通道被跳过：不进 ZIP、记入 skipped 与 missingChannels', async () => {
    const result = buildConditionPack(
      makeInput({ channels: { ...ALL_CHANNELS, beauty: 'data:image/png;base64,' } }),
    )
    expect(result.included).not.toContain('beauty')
    expect(result.skipped).toEqual(['beauty'])
    const files = await unzip(result)
    expect(Object.keys(files)).not.toContain('beauty.png')
    const meta = JSON.parse(strFromU8(files['metadata.json']))
    expect(meta.missingChannels).toContain('beauty')
  })

  it('所有通道都是空载荷时抛错，不产出只有 metadata 的空包', () => {
    const empty = { ...ALL_CHANNELS }
    for (const id of CONDITION_PACK_CHANNELS) empty[id] = 'data:image/png;base64,'
    expect(() => buildConditionPack(makeInput({ channels: empty }))).toThrow(/还没有生成任何通道图/)
  })
})

describe('B8. 文件名格式 {模型名}_condition-pack_{YYYYMMDD-HHmmss}.zip', () => {
  it('标准样例逐字符对得上', () => {
    expect(conditionPackFileName('as1-oc-214.stp', new Date(2025, 0, 2, 9, 30, 15)))
      .toBe('as1-oc-214_condition-pack_20250102-093015.zip')
  })

  it('时间戳各段都补零', () => {
    expect(packTimestamp(new Date(2025, 10, 5, 4, 5, 6))).toBe('20251105-040506')
  })

  it('真实调用产出的文件名匹配约定正则', () => {
    expect(buildConditionPack(makeInput()).fileName).toMatch(/^as1-oc-214_condition-pack_\d{8}-\d{6}\.zip$/)
  })

  it('没有扩展名的文件名也能用', () => {
    expect(conditionPackFileName('model', new Date(2025, 0, 1, 0, 0, 0))).toBe('model_condition-pack_20250101-000000.zip')
  })

  it('多段扩展名只剥最后一段', () => {
    expect(baseNameOf('a.b.step')).toBe('a.b')
  })

  it('空格与路径非法字符替换成下划线', () => {
    expect(baseNameOf('my part/1.stp')).toBe('my_part_1')
  })

  it('空文件名回退到 model', () => {
    expect(baseNameOf('')).toBe('model')
  })
})

describe('B9. dataUrlToBytes 编解码', () => {
  it('base64 分支解出的长度与 atob 一致', () => {
    const bytes = dataUrlToBytes(PNG_1PX_DATA_URL)
    expect(bytes.length).toBe(atob(PNG_1PX_B64).length)
  })

  it('解出的字节以 PNG 魔数开头', () => {
    const bytes = dataUrlToBytes(PNG_1PX_DATA_URL)
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  it('非 base64 的 dataURL 走 decodeURIComponent 分支', () => {
    expect(dataUrlToBytes('data:image/svg+xml,%3Csvg%2F%3E').length).toBe(6)
  })

  it('非 dataURL 输入抛错', () => {
    expect(() => dataUrlToBytes('https://example.com/a.png')).toThrow(/不是有效 dataURL/)
  })

  it('空串抛错', () => {
    expect(() => dataUrlToBytes('')).toThrow(/不是有效 dataURL/)
  })
})
