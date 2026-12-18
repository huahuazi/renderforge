import type { Topology } from './parseCad'
import type { Selection } from '../types'

type FeatureKind = 'vertex' | 'edge'
type ProjectedHit = { partId: string; index: number; x: number; y: number; z: number; dist: number }
/** Screen-space snap, independent of model units, zoom, and devicePixelRatio.
 * Coordinates for the depth test are at the snapped feature, not at the cursor. */
export function pickFeature(kind: FeatureKind, parts: Iterable<readonly [string, Topology]>, m: ArrayLike<number>,
  width: number, height: number, x: number, y: number, visibleAt: (xNdc:number,yNdc:number,zNdc:number) => boolean): Selection | null {
  const candidates: ProjectedHit[] = [], radius = kind === 'vertex' ? 9 : 6
  // Homogeneous clipping keeps edges crossing the camera's near plane pickable.
  type Clip = { x:number; y:number; z:number; w:number }
  const a: Clip = {x:0,y:0,z:0,w:0}, b = {...a}
  function project(array: Float32Array, i: number, p: Clip) {
    const X=array[i], Y=array[i+1], Z=array[i+2]
    p.x=m[0]*X+m[4]*Y+m[8]*Z+m[12]; p.y=m[1]*X+m[5]*Y+m[9]*Z+m[13]
    p.z=m[2]*X+m[6]*Y+m[10]*Z+m[14]; p.w=m[3]*X+m[7]*Y+m[11]*Z+m[15]
  }
  function consider(partId: string,index: number,px: number,py: number,z: number) {
    const d = (px-x)**2 + (py-y)**2
    if (d <= radius*radius && px>=0 && px<=width && py>=0 && py<=height)
      candidates.push({partId,index,x:px*2/width-1,y:1-2*py/height,z,dist:d})
  }
  const sx=(p:Clip)=>(1+p.x/p.w)*width/2, sy=(p:Clip)=>(1-p.y/p.w)*height/2
  function cut(p:Clip,q:Clip,dp:number,dq:number) {
    const t=dp/(dp-dq); p.x+=(q.x-p.x)*t; p.y+=(q.y-p.y)*t; p.z+=(q.z-p.z)*t; p.w+=(q.w-p.w)*t
  }
  for (const [partId,g] of parts) {
    if (kind === 'vertex') {
      for (let i=0;i<g.vertices.length;i+=3) {
        project(g.vertices,i,a)
        if (a.w>0 && Math.abs(a.z)<=a.w) consider(partId,i/3,sx(a),sy(a),a.z/a.w)
      }
    } else for (let e=0;e+1<g.edgeOffsets.length;e++) {
      for (let n=g.edgeOffsets[e]+1;n<g.edgeOffsets[e+1];n++) {
        project(g.edgePoints,3*(n-1),a); project(g.edgePoints,3*n,b)
        const an=a.w+a.z,bn=b.w+b.z
        if (an<0 && bn<0) continue
        if (an<0) cut(a,b,an,bn); else if (bn<0) cut(b,a,bn,an)
        const af=a.w-a.z,bf=b.w-b.z
        if (af<0 && bf<0) continue
        if (af<0) cut(a,b,af,bf); else if (bf<0) cut(b,a,bf,af)
        if (a.w<=0 || b.w<=0) continue
        const ax=sx(a), ay=sy(a), dx=sx(b)-ax, dy=sy(b)-ay, len=dx*dx+dy*dy
        const t=len ? Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/len)) : Number(b.z/b.w<a.z/a.w)
        consider(partId,e,ax+t*dx,ay+t*dy,(1-t)*a.z/a.w+t*b.z/b.w)
      }
    }
  }
  candidates.sort((a,b)=>a.dist-b.dist || a.z-b.z)
  for (const hit of candidates) if (visibleAt(hit.x,hit.y,hit.z)) return {kind,partId:hit.partId,index:hit.index}
  return null
}
