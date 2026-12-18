import { describe,it,expect } from 'vitest'
import { Matrix4 } from 'three'
import type { Topology } from '../parseCad'
import { pickFeature } from '../topologyPick'

const matrix=new Matrix4().elements
function features(vertices:number[]=[],edgePoints:number[]=[],offsets:number[]=[]):Topology {
  return {vertices:new Float32Array(vertices),edgePoints:new Float32Array(edgePoints),edgeOffsets:new Uint32Array(offsets)}
}
const visible = () => true
const both=new Map([['back',features([0,0,.5],[-.9,0,.5,.9,0,.5],[0,2])],['front',features([0,0,-.5],[-.9,0,-.5,.9,0,-.5],[0,2])]])
describe('视口拾取按 CSS 像素吸附，不会选择背后的几何',()=>{
  it.each(['edge','vertex'] as const)('%s · 重合候选选择前方',kind=>{
    expect(pickFeature(kind,both,matrix,200,100,100,50,visible)).toMatchObject({kind,partId:'front',index:0})
  })
  it('更靠近鼠标但被遮挡的顶点不抢选；在候选点而不是光标位置测深',()=>{
    const g=new Map([['a',features([0,0,.5,.05,0,-.5])]])
    expect(pickFeature('vertex',g,matrix,200,100,100,50,(u,v,z)=>z<0 && u>0.04)).toMatchObject({index:1})
    expect(pickFeature('vertex',g,matrix,200,100,100,50,()=>false)).toBeNull()
  })
  it.each([200,1000])('窗口宽 %i 时顶点容差不变；面内部不能退化成选整件',width=>{
    const g=new Map([['one',features([0,0,0])]])
    expect(pickFeature('vertex',g,matrix,width,200,width/2+8,100,visible)).not.toBeNull()
    expect(pickFeature('vertex',g,matrix,width,200,width/2+10,100,visible)).toBeNull()
    expect(pickFeature('edge',g,matrix,width,200,width/2,100,visible)).toBeNull()
  })
  it('曲边命中折线中段而非端点之间的弦；不会连接两个不同边',()=>{
    const g=new Map([['one',features([],[-.75,0,0, 0,.75,0, .75,0,0, .75,-.75,0, -.75,-.75,0],[0,3,5])]])
    expect(pickFeature('edge',g,matrix,200,200,100,26,visible)).toMatchObject({index:0})
    expect(pickFeature('edge',g,matrix,200,200,100,176,visible)).toMatchObject({index:1})
    for(const [x,y] of [[100,100],[175,145]]) expect(pickFeature('edge',g,matrix,200,200,x,y,visible)).toBeNull()
  })
  it('近裁剪面的后方不得命中，跨越近裁面的边仍可点选',()=>{
    const g=new Map([['one',features([0,0,-2],[-.8,0,-2,.8,0,0],[0,2])]])
    expect(pickFeature('vertex',g,matrix,200,100,100,50,visible)).toBeNull()
    expect(pickFeature('edge',g,matrix,200,100,20,50,visible)).toBeNull()
    expect(pickFeature('edge',g,matrix,200,100,150,50,visible)).not.toBeNull()
  })
})
