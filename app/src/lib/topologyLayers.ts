import * as THREE from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { Topology } from './parseCad'
import type { PickMode, Selection } from '../types'

type Feature = { kind: 'vertex' | 'edge'; partId: string; index: number }
type Graphic = THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | LineSegments2
const keyOf = (s: Feature) => `${s.partId}/${s.kind}/${s.index}`
function graphic(g: Topology, kind: 'vertex' | 'edge', color: string, size: number, index?: number): Graphic {
  if (kind === 'vertex') {
    const p = index == null ? g.vertices : g.vertices.subarray(index * 3, index * 3 + 3)
    const mat = new THREE.PointsMaterial({
      color,
      size,
      sizeAttenuation: false,
      depthWrite: false,
      toneMapped: false,
    })
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\ngl_Position.z -= 0.000003 * gl_Position.w;',
      )
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <clipping_planes_fragment>',
        '#include <clipping_planes_fragment>\nif (distance(gl_PointCoord,vec2(0.5))>0.5) discard;',
      )
    }
    return new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(p, 3)),
      mat,
    )
  }
  const first = index ?? 0,
    end = index == null ? g.edgeOffsets.length - 1 : index + 1
  let segments = 0
  for (let e = first; e < end; e++) segments += Math.max(0, g.edgeOffsets[e + 1] - g.edgeOffsets[e] - 1)
  const coords = new Float32Array(segments * 6)
  let cursor = 0
  for (let e = first; e < end; e++)
    for (let n = g.edgeOffsets[e] + 1; n < g.edgeOffsets[e + 1]; n++) {
      coords.set(g.edgePoints.subarray(n * 3 - 3, n * 3 + 3), cursor)
      cursor += 6
    }
  const geo = new LineSegmentsGeometry().setPositions(coords)
  const mat = new LineMaterial({
    color: new THREE.Color(color).getHex(),
    linewidth: size,
    depthWrite: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })
  return new LineSegments2(geo, mat)
}
function discard(obj: Graphic) {
  obj.removeFromParent()
  obj.geometry.dispose()
  obj.material.dispose()
}
/** Separate base wire geometry, temporary snap guides/selection, and saved-color ink.
 * One batched guide per part; only explicitly painted features get their own graphic. */
export class TopologyLayers {
  readonly guides = new THREE.Group()
  readonly ink = new THREE.Group()
  readonly bare = new THREE.Group()
  private parts = new Map<string, { geometry: Topology; visible: boolean }>()
  private marks = new Map<string, { graphic: Graphic; color: string }>()
  private selected: Graphic | null = null
  add(partId: string, g: Topology, bareKind: 'edge' | 'vertex' | null, base: string) {
    this.parts.set(partId, { geometry: g, visible: true })
    if (bareKind) this.attach(this.bare, graphic(g, bareKind, base, bareKind === 'edge' ? 1.6 : 5), partId, 0)
  }
  private attach(group: THREE.Group, obj: Graphic, id: string, order: number) {
    obj.userData.partId = id
    obj.visible = this.parts.get(id)?.visible ?? false
    obj.renderOrder = order
    group.add(obj)
  }
  setMode(mode: PickMode) {
    for (const obj of [...this.guides.children]) discard(obj as Graphic)
    this.selected = null
    if (mode !== 'edge' && mode !== 'vertex') return
    for (const [id, { geometry: g }] of this.parts) {
      if (!(mode === 'vertex' ? g.vertices : g.edgePoints).length) continue
      this.attach(
        this.guides,
        graphic(g, mode, mode === 'vertex' ? '#87d8e7' : '#62a6ba', mode === 'vertex' ? 5 : 1.4),
        id,
        1,
      )
    }
  }
  select(s: Selection | null) {
    if (this.selected) discard(this.selected)
    this.selected = null
    if (!s || (s.kind !== 'vertex' && s.kind !== 'edge')) return
    const part = this.parts.get(s.partId)
    if (!part) return
    this.selected = graphic(part.geometry, s.kind, '#ffad43', s.kind === 'vertex' ? 13 : 6, s.index)
    this.attach(this.guides, this.selected, s.partId, 2)
  }
  selectBare(id: string) {
    const g = this.parts.get(id)?.geometry
    if (!g) return
    this.selected = graphic(
      g,
      g.edgePoints.length ? 'edge' : 'vertex',
      '#ffad43',
      g.edgePoints.length ? 5 : 12,
    )
    this.attach(this.guides, this.selected, id, 2)
  }
  paint(s: Feature, color: string) {
    const key = keyOf(s),
      old = this.marks.get(key)
    if (old) {
      old.graphic.material.color.set(color)
      old.color = color
      return
    }
    const part = this.parts.get(s.partId)
    if (!part) return
    const obj = graphic(part.geometry, s.kind, color, s.kind === 'vertex' ? 8 : 3, s.index)
    this.attach(this.ink, obj, s.partId, s.kind === 'vertex' ? 4 : 3)
    this.marks.set(key, { graphic: obj, color })
  }
  color(s: Feature) {
    return this.marks.get(keyOf(s))?.color
  }
  setBaseColor(id: string, color: string) {
    for (const obj of this.bare.children)
      if (obj.userData.partId === id) (obj as Graphic).material.color.set(color)
  }
  setVisible(id: string, visible: boolean) {
    const part = this.parts.get(id)
    if (part) part.visible = visible
    for (const g of [this.guides, this.bare, this.ink])
      for (const o of g.children) if (o.userData.partId === id) o.visible = visible
  }
  clearMarks() {
    for (const v of this.marks.values()) discard(v.graphic)
    this.marks.clear()
  }
  clear() {
    for (const g of [this.guides, this.bare, this.ink]) for (const o of [...g.children]) discard(o as Graphic)
    this.parts.clear()
    this.marks.clear()
    this.selected = null
  }
}
