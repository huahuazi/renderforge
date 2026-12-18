import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { createInstance } from 'libcascade/single/init'
import { readCad } from '../readCad'

let oc
beforeAll(async () => { oc = await createInstance() }, 30000)
const read = name => readCad(oc, readFileSync(new URL(name,import.meta.url)), name.split('/').at(-1))
const fixture = name => read(`./fixtures/${name}`)
const triples = array => Array.from({length:array.length/3},(_,i)=>Array.from(array.subarray(3*i,3*i+3)))
const points = array => new Set(triples(array).map(p=>p.join(',')))

describe('从真实 CAD 文件获取拾取拓扑',()=>{
  it.each(['cube.step','cube.iges','cube.brep'])('%s：8 点 12 边 6 面 1 体，而非三角网格线',name=>{
    const {data,geometryByPart}=fixture(name)
    expect(data.parts).toHaveLength(1)
    const [part]=data.parts, g=geometryByPart.get(part.id)
    expect(part).toMatchObject({kind:'solid',vertexCount:8,edgeCount:12,faceCount:6,triCount:12})
    expect(points(g.vertices).size).toBe(8)
    expect(data.bboxSize).toEqual([10,10,10])
    for (let e=0;e<12;e++) {
      const [a,b]=triples(g.edgePoints.subarray(3*g.edgeOffsets[e],3*g.edgeOffsets[e+1]))
      expect(Math.hypot(...a.map((v,j)=>v-b[j]))).toBeCloseTo(10)
    }
    for (const f of data.faces) expect(Array.from(g.triangleFace.slice(f.triStart,f.triStart+f.triCount))).toEqual([f.localIndex,f.localIndex])
  })
  it('曲边保持完整折线，与可见面的三角化吻合（圆柱只有两个 CAD 顶点）',()=>{
    const {data,geometryByPart}=fixture('cylinder.brep'), [part]=data.parts, g=geometryByPart.get(part.id)
    expect(part).toMatchObject({kind:'solid',vertexCount:2,edgeCount:3,faceCount:3})
    const rings=Array.from({length:3},(_,i)=>triples(g.edgePoints.subarray(3*g.edgeOffsets[i],3*g.edgeOffsets[i+1]))).filter(p=>p.length>4)
    expect(rings).toHaveLength(2)
    const mesh=points(g.position)
    for (const ring of rings) for (const p of ring) { expect(mesh.has(p.join(','))).toBe(true); expect(Math.hypot(p[0],p[1])).toBeCloseTo(4) }
  })
  it('没有实体的面和线框都能导入，不误报为实体',()=>{
    expect(fixture('sheet.brep').data.parts[0]).toMatchObject({kind:'surface',faceCount:1,edgeCount:4,vertexCount:4})
    const {data,geometryByPart}=fixture('polyline.brep')
    expect(data.parts[0]).toMatchObject({kind:'wire',faceCount:0,edgeCount:2,vertexCount:3})
    expect([...geometryByPart.values()][0].edgePoints.length).toBeGreaterThanOrEqual(12)
  })
  it('装配内的重复件具有独立身份，点、边、面都在对应实例的位置',()=>{
    const {data,geometryByPart}=read('../../../public/samples/as1-oc-214.stp')
    expect(data.parts.filter(p=>p.kind==='solid')).toHaveLength(18)
    expect(data.bboxSize).toEqual([200,150,84])
    const centers=['nut_1','nut_2'].map(name=>{
      const p=data.parts.find(p=>p.name===name),g=geometryByPart.get(p.id), mesh=points(g.position)
      for(const point of triples(g.vertices)) expect(mesh.has(point.join(','))).toBe(true)
      for(const point of triples(g.edgePoints)) expect(mesh.has(point.join(','))).toBe(true)
      const x=triples(g.vertices).map(v=>v[0]); return (Math.max(...x)+Math.min(...x))/2
    })
    expect(centers).toEqual([176.5,3.5])
    expect(new Set(data.parts.map(p=>p.id)).size).toBe(18)
  })
  it('台灯示例包含可以独立编辑的灯罩、底座和开关',()=>{
    const {data}=read('../../../public/samples/studio-lamp.brep')
    expect(data.parts).toHaveLength(15)
    expect(data.parts.every(p=>p.kind==='solid'&&p.triCount>0)).toBe(true)
    expect(data.bboxSize[2]).toBeCloseTo(100.2)
  })
  it('外部引用无几何时说明原因，不报告导入成功',()=>{
    expect(()=>read('../../../public/samples/s1_pe_214.stp')).toThrow(/不含可显示的几何/)
  })
})
