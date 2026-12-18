import type { OpenCascadeInstance, TopoDS_Shape, TopAbs_ShapeEnum, TopLoc_Location, TDF_Label, TDataStd_Name } from 'libcascade/single/init'
import type { ModelData, PartKind } from '../types'
import type { ParsedModel, PartGeometryData } from './parseCad'

// OCCT value/handle wrappers live in WASM, not on the JS GC heap. Bound their
// lifetimes to one label/shape/face; release hot-loop node values immediately.
type Owned = { delete(): void }
type Own = <T extends Owned>(value: T) => T
function scope<T>(fn: (own: Own) => T): T {
  const owned: Owned[] = []
  try { return fn(value => { owned.push(value); return value }) }
  finally { for (let i = owned.length - 1; i >= 0; i--) owned[i].delete() }
}
function matrix(loc: TopLoc_Location) {
  const tr = loc.Transformation()
  try { return Array.from({ length: 12 }, (_, i) => tr.Value(1 + Math.floor(i / 4), 1 + i % 4)) }
  finally { tr.delete() }
}
function xyz(out: Float32Array | number[], i: number, m: number[], p: Owned & { X(): number; Y(): number; Z(): number }, direction = 0) {
  const x = p.X(), y = p.Y(), z = p.Z(); p.delete()
  const a = m[0]*x + m[1]*y + m[2]*z, b = m[4]*x + m[5]*y + m[6]*z, c = m[8]*x + m[9]*y + m[10]*z
  if (direction) {
    const k = direction / (Math.hypot(a,b,c) || 1)
    out[i] = a*k; out[i+1] = b*k; out[i+2] = c*k
  } else { out[i] = a+m[3]; out[i+1] = b+m[7]; out[i+2] = c+m[11] }
}

/** Tessellate real OCCT faces; topology IDs are obtained from indexed native
 * subshape maps, never from coincident positions, normals or triangle edges. */
export function readCad(oc: OpenCascadeInstance, bytes: Uint8Array, fileName: string): ParsedModel {
  const data: ModelData = { parts: [], faces: [], totalTriangles: 0, bboxSize: [0,0,0], fileName }
  const geometryByPart = new Map<string, PartGeometryData>()
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  const K = oc.TopAbs_ShapeEnum, S = oc.XCAFDoc_ShapeTool
  const indexShapes = (shape: TopoDS_Shape, kind: TopAbs_ShapeEnum, own: Own) => {
    const map = own(new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher())
    oc.TopExp.MapShapes(shape, kind, map)
    return map
  }
  const ext = fileName.split('.').at(-1)!.toLowerCase(), path = `/input.${ext}`
  oc.FS.writeFile(path, bytes)
  try { return scope(ownDoc => {
    const progress = ownDoc(new oc.Message_ProgressRange())
    const doc = ownDoc(new oc.TDocStd_Document(ownDoc(new oc.TCollection_ExtendedString('BinXCAF'))))
    const main = ownDoc(doc.Main()), shapes = ownDoc(oc.XCAFDoc_DocumentTool.ShapeTool(main))
    const colors = ownDoc(oc.XCAFDoc_DocumentTool.ColorTool(main)), color = ownDoc(new oc.Quantity_Color())
    const nameID = ownDoc(oc.TDataStd_Name.GetID())
    const nameOf = (lab: TDF_Label) => scope(own => {
      const attr = lab.FindAttribute(nameID).anAttribute as TDataStd_Name | null
      if (!attr) return ''
      return own(new oc.TCollection_AsciiString(own(own(attr).Get()), '\0')).ToCString().trim()
    })
    const colorTypes = [oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf, oc.XCAFDoc_ColorType.XCAFDoc_ColorGen]
    function colorOf(target: TDF_Label | TopoDS_Shape) {
      for (const type of colorTypes) {
        const found = target instanceof oc.TDF_Label ? oc.XCAFDoc_ColorTool.GetColor(target, type, color) : colors.GetColor(target, type, color)
        if (found) return '#' + [color.Red(),color.Green(),color.Blue()].map(v =>
          Math.round(Math.min(1,Math.max(0,oc.Quantity_Color.Convert_LinearRGB_To_sRGB(v))) * 255).toString(16).padStart(2,'0')).join('')
      }
    }

    function emit(shape: TopoDS_Shape, occurrence: TopLoc_Location, kind: PartKind, name: string, base?: string) {
      scope(own => {
        const meshIndex = data.parts.length, partId = `part-${meshIndex}`, faceStart = data.faces.length, triStart = data.totalTriangles
        const vm = indexShapes(shape, K.TopAbs_VERTEX, own), em = indexShapes(shape, K.TopAbs_EDGE, own), fm = indexShapes(shape, K.TopAbs_FACE, own)
        if (!vm.Extent() && !em.Extent() && !fm.Extent()) return
        const bbox = own(new oc.Bnd_Box()); oc.BRepBndLib.Add(shape, bbox, false)
        const tolerance = Math.max(1e-6, Math.sqrt(bbox.SquareExtent()) * 0.001)
        if (fm.Extent()) own(new oc.BRepMesh_IncrementalMesh(shape, tolerance, false, 0.35, false))
        const world = matrix(occurrence)
        const vertices = new Float32Array(vm.Extent() * 3)
        for (let v = 1; v <= vm.Extent(); v++) scope(tmp => {
          xyz(vertices, 3*(v-1), world, oc.BRep_Tool.Pnt(tmp(oc.TopoDS.Vertex(tmp(vm.FindKey(v))))))
        })
        const lines: (number[] | undefined)[] = new Array(em.Extent())
        const positions: Float32Array[] = [], normals: Float32Array[] = []
        let triCount = 0
        for (let f = 1; f <= fm.Extent(); f++) scope(tmp => {
          const face = tmp(oc.TopoDS.Face(tmp(fm.FindKey(f)))), loc = tmp(new oc.TopLoc_Location())
          const tri = oc.BRep_Tool.Triangulation(face, loc, 0)
          if (!tri) return
          tmp(tri)
          const count = tri.NbTriangles()
          if (!count) return
          oc.BRepLib_ToolTriangulatedShape.ComputeNormals(face, tri)
          const m = matrix(tmp(occurrence.Multiplied(loc)))
          const reversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED
          const mirrored = (m[0]*(m[5]*m[10]-m[6]*m[9]) - m[1]*(m[4]*m[10]-m[6]*m[8]) + m[2]*(m[4]*m[9]-m[5]*m[8])) < 0
          const nodes = new Float32Array(3*(tri.NbNodes()+1)), dirs = new Float32Array(nodes.length)
          for (let n = 1; n <= tri.NbNodes(); n++) {
            xyz(nodes, n*3, m, tri.Node(n)); xyz(dirs, n*3, m, tri.Normal(n), reversed ? -1 : 1)
          }
          const pos = new Float32Array(9*count), norm = new Float32Array(pos.length)
          for (let t = 0; t < count; t++) {
            const triangle = tri.Triangle(t+1), { theN1: a, theN2: b, theN3: c } = triangle.Get(); triangle.delete()
            const flip = reversed !== mirrored
            for (const [k,n] of [a, flip ? c : b, flip ? b : c].entries()) {
              const dst = 9*t + 3*k
              for (let j=0;j<3;j++) { pos[dst+j] = nodes[3*n+j]; norm[dst+j] = dirs[3*n+j] }
            }
          }
          const localIndex = positions.length
          data.faces.push({ index: faceStart+localIndex, partId, localIndex, triStart: triStart+triCount, triCount: count, color: colorOf(face) })
          positions.push(pos); normals.push(norm); triCount += count
          const edges = indexShapes(face,K.TopAbs_EDGE,tmp)
          for (let e = 1; e <= edges.Extent(); e++) scope(edgeOwn => {
            const key = edgeOwn(edges.FindKey(e)), id = em.FindIndex(key)-1
            if (id < 0 || lines[id]) return
            const edge = edgeOwn(oc.TopoDS.Edge(key))
            if (oc.BRep_Tool.Degenerated(edge)) return
            const poly = oc.BRep_Tool.PolygonOnTriangulation(edge,tri,loc)
            if (!poly) return
            edgeOwn(poly)
            const coords: number[] = []
            for (let i=1;i<=poly.NbNodes();i++) { const j=3*poly.Node(i); coords.push(nodes[j],nodes[j+1],nodes[j+2]) }
            if (coords.length >= 6) lines[id] = coords
          })
        })
        // Edges with no supporting face (wireframe BREP / IGES): sample the
        // curve itself. Never substitute a straight chord for a curved edge.
        for (let e=0;e<lines.length;e++) if (!lines[e]) scope(tmp => {
          const edge = tmp(oc.TopoDS.Edge(tmp(em.FindKey(e+1))))
          if (oc.BRep_Tool.Degenerated(edge)) return
          const curve = tmp(new oc.BRepAdaptor_Curve(edge))
          const samples = tmp(new oc.GCPnts_QuasiUniformDeflection(curve,tolerance,oc.GeomAbs_Shape.GeomAbs_C0))
          if (!samples.IsDone()) return
          const coords: number[] = []
          for (let i=1;i<=samples.NbPoints();i++) xyz(coords,coords.length,world,samples.Value(i))
          lines[e] = coords
        })
        const edgeOffsets = new Uint32Array(lines.length+1)
        for (let e=0;e<lines.length;e++) edgeOffsets[e+1] = edgeOffsets[e] + (lines[e]?.length ?? 0)/3
        const edgePoints = new Float32Array(edgeOffsets[lines.length]*3)
        lines.forEach((line,e) => { if (line) edgePoints.set(line,3*edgeOffsets[e]) })
        if (!triCount && !edgePoints.length && !vertices.length) return
        const position = new Float32Array(triCount*9), normal = new Float32Array(position.length), triangleFace = new Int32Array(triCount)
        let offset = 0
        positions.forEach((p,f) => { position.set(p,offset); normal.set(normals[f],offset); triangleFace.fill(f,offset/9,(offset+p.length)/9); offset += p.length })
        for (const array of [position,vertices,edgePoints]) for (let i=0;i<array.length;i+=3) for (let j=0;j<3;j++) {
          lo[j]=Math.min(lo[j],array[i+j]); hi[j]=Math.max(hi[j],array[i+j])
        }
        geometryByPart.set(partId,{ position, normal, triangleFace, vertices, edgePoints, edgeOffsets })
        data.parts.push({ id: partId, name: name || `部件 ${meshIndex+1}`, meshIndex, kind, faceStart, faceCount: positions.length,
          triStart, triCount, vertexCount: vertices.length/3, edgeCount: lines.length, color: base ?? '#b9c0c8', visible: true })
        data.totalTriangles += triCount
      })
    }

    function split(shape: TopoDS_Shape, location: TopLoc_Location, name: string, base?: string) {
      const k = shape.ShapeType()
      if (k === K.TopAbs_COMPOUND || k === K.TopAbs_COMPSOLID) {
        scope(own => {
          const it = own(new oc.TopoDS_Iterator(shape,true,true))
          let i=0
          while (it.More()) { scope(tmp => { const child=tmp(it.Value()); split(child,location,`${name || '部件'} · ${++i}`,colorOf(child) ?? base) }); it.Next() }
        })
      } else {
        const kind: PartKind = k === K.TopAbs_SOLID ? 'solid' : k === K.TopAbs_WIRE || k === K.TopAbs_EDGE ? 'wire' : k === K.TopAbs_VERTEX ? 'vertex' : 'surface'
        emit(shape,location,kind,name,base)
      }
    }
    const origin = ownDoc(new oc.TopLoc_Location())
    if (ext === 'brep') {
      const shape = ownDoc(new oc.TopoDS_Shape())
      if (!oc.BRepTools.Read(shape,path,ownDoc(new oc.BRep_Builder()),progress) || shape.IsNull()) throw new Error('无法解析 BREP 文件')
      split(shape, origin, fileName.replace(/\.brep$/i,''))
    } else {
      const reader = ownDoc(/^igs$|^iges$/.test(ext) ? new oc.IGESCAFControl_Reader() : new oc.STEPCAFControl_Reader())
      if (!reader.Perform(path,doc,progress)) throw new Error('无法解析 CAD 文件，请检查格式或重新导出')
      function visit(label: TDF_Label, parent: TopLoc_Location, inherited?: string) {
        scope(own => {
          const ref = own(new oc.TDF_Label()), isRef = S.GetReferredShape(label,ref), def = isRef ? ref : label
          // Only apply the occurrence transform here. S.GetShape(def) and
          // triangle/vertex accessors already carry the definition's location.
          const loc = isRef ? own(parent.Multiplied(own(S.GetLocation(label)))) : parent
          const base = colorOf(label) ?? colorOf(def) ?? inherited
          if (S.IsAssembly(def)) {
            const children = own(new oc.NCollection_Sequence_TDF_Label()); S.GetComponents(def,children,false)
            for (let i=1;i<=children.Length();i++) scope(tmp => visit(tmp(children.Value(i)),loc,base))
          } else {
            const shape = own(S.GetShape(def))
            if (!shape.IsNull()) split(shape,loc,nameOf(label) || nameOf(def),base)
          }
        })
      }
      const roots = ownDoc(new oc.NCollection_Sequence_TDF_Label()); shapes.GetFreeShapes(roots)
      for (let i=1;i<=roots.Length();i++) scope(tmp => visit(tmp(roots.Value(i)),origin))
    }
    if (!data.parts.length || !lo.every(Number.isFinite) || !hi.every(Number.isFinite)) throw new Error('文件不含可显示的几何；若是外部引用装配，请导出包含零件的完整文件')
    data.bboxSize = [hi[0]-lo[0],hi[1]-lo[1],hi[2]-lo[2]]
    return { data, geometryByPart }
  }) } finally { oc.FS.unlink(path) }
}
