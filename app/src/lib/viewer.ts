import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type {
  CameraCandidate,
  CameraState,
  ChannelId,
  FaceCluster,
  FaceInfo,
  MaterialPreset,
  PartInfo,
  Selection,
  PickMode,
} from '../types'
import { guessPresetByColor } from '../types'
import type { ParsedModel, PartGeometryData } from './parseCad'
import { pickFeature } from './topologyPick'
import { TopologyLayers } from './topologyLayers'
import { faceFloatRange } from './triRange'
import { cameraClipRange, contourScore, type DirectionScore } from './framing'
import { buildFaceClusters } from './cluster'
import {
  describeHighlightFailure,
  describeHighlightWarn,
  gatherSelectionPositions,
  type SelectionPartInfo,
} from './selection'

import {
  full,
  whole,
  maskCode,
  emptyPaint,
  surface,
  views,
  dominantPixel,
  type Light,
  type Vec,
  type Paint,
  type Frame,
  type Shot,
} from './studio'
import { readEnvironment, setFinish } from './finishes'
interface ChannelTargets {
  beauty: THREE.WebGLRenderTarget
  depth: THREE.WebGLRenderTarget
  normal: THREE.WebGLRenderTarget
  mask: THREE.WebGLRenderTarget
  albedo: THREE.WebGLRenderTarget
}

export class Viewer {
  private scene = new THREE.Scene()
  private camera: THREE.PerspectiveCamera | (THREE.OrthographicCamera & { aspect: number; fov: number })
  private renderer: THREE.WebGLRenderer
  private controls: OrbitControls
  private canvas: HTMLCanvasElement

  private partMeshes = new Map<string, THREE.Mesh>()
  private maskMaterials = new Map<string, THREE.MeshBasicMaterial>()
  private partData = new Map<string, PartGeometryData>()
  private partById = new Map<string, PartInfo>()
  private topology = new TopologyLayers()
  private mode: PickMode = 'face'
  private recoloredParts = new Set<string>()

  private faceColor = new Map<number, string>()
  private partColor = new Map<string, string>()
  /** 每个部件当前套用的材质预设（用于右栏回显与提示词描述） */
  private partPreset = new Map<string, MaterialPreset>()
  private faces: FaceInfo[] = []
  private parts: PartInfo[] = []
  /** 全局 faceIndex → 面簇 id */
  private clusterOfFace = new Map<number, string>()
  private clusterById = new Map<string, FaceCluster>()
  private clusteredParts = new Set<string>()
  /** 高亮因几何数据异常被降级时回调（供 UI 显示一行原因，不要静默） */
  onHighlightWarning: ((message: string) => void) | null = null

  private highlight: THREE.Mesh | null = null
  private highlightEdge: THREE.LineSegments | null = null

  /** 取景打分专用：纯白剪影材质，避免零件配色影响像素统计 */
  private silhouetteMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff })

  private envTexture: THREE.Texture | null = null
  private targets: ChannelTargets | null = null
  private raf = 0
  private cameraCandidates: CameraCandidate[] = []
  private clipBounds: THREE.Sphere | null = null
  private viewDirection = new THREE.Vector3()
  private eyeToCenter = new THREE.Vector3()

  private customEnvironment?: THREE.DataTexture
  private lastLight?: Light
  private currentPaint: Paint = emptyPaint()
  private multi = new THREE.Group()
  private reflections = new THREE.Group()
  private key = new THREE.DirectionalLight('#ffffff', 2.2)
  private ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.25 }))
  private changed = () => {
    this.updateClipPlanes()
    if (!this.viewing) this.onCameraChange?.(this.getCameraState())
  }
  onCameraChange?: (state: CameraState) => void
  private viewing = false
  private syncProjection() {
    const c = this.camera
    if (c instanceof THREE.OrthographicCamera) {
      c.left = -c.top * c.aspect
      c.right = c.top * c.aspect
      c.bottom = -c.top
    }
    c.updateProjectionMatrix()
  }
  // OrbitControls caches its local up axis. Recreate it when the product's base changes.
  private cameraType(up: Vec, ortho: boolean, fov: number, height: number) {
    const c = this.camera
    if (ortho !== c instanceof THREE.OrthographicCamera || !c.up.equals(new THREE.Vector3(...up))) {
      const old = this.controls
      old.removeEventListener('change', this.changed)
      old.dispose()
      this.camera = ortho
        ? Object.assign(new THREE.OrthographicCamera(-1, 1, 1, -1), { aspect: c.aspect, fov })
        : new THREE.PerspectiveCamera(fov, c.aspect)
      this.camera.position.copy(c.position)
      this.camera.up.set(...up)
      this.controls = new OrbitControls(this.camera, this.canvas)
      const o = this.controls
      o.target.copy(old.target)
      o.enabled = old.enabled
      o.enableDamping = false
      o.screenSpacePanning = true
      o.mouseButtons.LEFT = old.mouseButtons.LEFT
      o.touches.ONE = old.touches.ONE
      o.addEventListener('change', this.changed)
    }
    this.camera.fov = fov
    if (this.camera instanceof THREE.OrthographicCamera) this.camera.top = height / 2
  }
  private silent<T>(fn: () => T) {
    const prev = this.viewing
    this.viewing = true
    try {
      return fn()
    } finally {
      this.viewing = prev
    }
  }
  restoreCamera(state: CameraState) {
    this.silent(() => {
      this.cameraType(
        state.up || [0, 1, 0],
        state.projection === 'orthographic',
        state.fov,
        state.height || 1,
      )
      this.camera.position.set(...state.position)
      this.camera.zoom = state.zoom || 1
      this.controls.target.set(...state.target)
      this.controls.update()
      this.updateClipPlanes()
      this.syncProjection()
    })
  }
  switchLens(fov: number, ortho: boolean) {
    const s = this.getCameraState(),
      pos = this.camera.position.clone().sub(this.controls.target),
      height =
        (s.projection === 'orthographic' ? s.height! : 2 * pos.length() * Math.tan((s.fov * Math.PI) / 360)) /
        (s.zoom || 1)
    pos.setLength(height / (2 * Math.tan((fov * Math.PI) / 360))).add(this.controls.target)
    this.restoreCamera({
      ...s,
      position: pos.toArray(),
      projection: ortho ? 'orthographic' : 'perspective',
      height,
      fov,
      zoom: 1,
    })
    return this.getCameraState()
  }
  move(shot: Shot) {
    this.silent(() => {
      if (shot.camera) this.restoreCamera(shot.camera)
      else if (shot.dir) this.setCameraPreset(shot.dir)
    })
    return this.getCameraState()
  }
  thumbnail(shot: Shot) {
    const prior = this.getCameraState()
    try {
      this.move(shot)
      return this.renderChannel('beauty', 154, 120)
    } finally {
      this.restoreCamera(prior)
    }
  }
  orbitAngle(angle: number) {
    const p = this.camera.position
      .clone()
      .sub(this.controls.target)
      .applyAxisAngle(this.camera.up, angle)
      .add(this.controls.target)
    this.restoreCamera({ ...this.getCameraState(), position: p.toArray() })
  }
  zoomBy(amount: number) {
    const c = this.getCameraState()
    if (c.projection === 'orthographic') c.zoom = (c.zoom || 1) * amount
    else
      c.position = this.camera.position
        .clone()
        .sub(this.controls.target)
        .multiplyScalar(1 / amount)
        .add(this.controls.target)
        .toArray()
    this.restoreCamera(c)
    return this.getCameraState()
  }
  getDirection(): Vec {
    return this.camera.position.clone().sub(this.controls.target).normalize().toArray()
  }
  private setLighting(light: Light) {
    const { key, ground } = this,
      fit = this.computeFit()
    if (!fit) return
    if (light.hdr !== this.lastLight?.hdr) {
      const next = light.hdr ? readEnvironment(light.hdr) : undefined
      this.customEnvironment?.dispose()
      this.customEnvironment = next
      this.scene.environment = next ?? this.envTexture
    }
    this.lastLight = light
    this.scene.background = null
    this.scene.environmentRotation.y = THREE.MathUtils.degToRad(light.rotation)
    this.scene.environmentIntensity = 0.85 * light.exposure
    for (const obj of this.scene.children) {
      if (obj instanceof THREE.Light && obj !== key) {
        obj.userData.basePower ??= obj.intensity
        obj.intensity = obj.userData.basePower * light.exposure
      }
    }
    const { center, radius: r } = fit,
      up = this.camera.up,
      az = THREE.MathUtils.degToRad(light.angle),
      q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up)
    key.color.set(light.tint)
    key.intensity = light.key * light.exposure
    key.position
      .set(Math.sin(az), 1.45, Math.cos(az))
      .applyQuaternion(q)
      .multiplyScalar(r * 3)
      .add(center)
    key.target.position.copy(center)
    key.target.updateMatrixWorld()
    Object.assign(key.shadow.camera, {
      near: 0.01 * r,
      far: 12 * r,
      left: -2 * r,
      right: 2 * r,
      top: 2 * r,
      bottom: -2 * r,
    })
    key.shadow.camera.updateProjectionMatrix()
    key.shadow.normalBias = 0.001 * r
    key.shadow.radius = light.softness
    const low = this.boundsPoints(fit.box).reduce((m, p) => Math.min(m, p.dot(up)), Infinity)
    ground.position.copy(center).addScaledVector(up, low - center.dot(up) - r * 0.001)
    ground.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), up)
    ground.scale.setScalar(12 * r)
    ground.material.opacity = light.shadow
    this.clearMirrors()
    if (light.reflection > 0.001) {
      const normal = up.clone(),
        m = new THREE.Matrix4().makeScale(1, -1, 1),
        rot = new THREE.Matrix4().makeRotationFromQuaternion(q)
      m.premultiply(rot).multiply(rot.clone().invert())
      m.setPosition(normal.multiplyScalar(2 * low))
      for (const mesh of this.partMeshes.values())
        if (mesh.visible) {
          const mat = new THREE.MeshBasicMaterial({
            vertexColors: true,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: light.reflection,
            depthWrite: false,
          })
          const mirror = new THREE.Mesh(mesh.geometry, mat)
          mirror.applyMatrix4(m)
          this.reflections.add(mirror)
        }
    }
  }
  private clearMirrors() {
    for (const mesh of this.reflections.children)
      (mesh as THREE.Mesh<THREE.BufferGeometry, THREE.Material>).material.dispose()
    this.reflections.clear()
  }
  private boundsPoints(b: THREE.Box3) {
    const arr: THREE.Vector3[] = []
    for (let i = 0; i < 8; i++)
      arr.push(
        new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z),
      )
    return arr
  }
  dimensions(aspect: number) {
    const box = this.computeFit()?.box
    if (!box) return []
    const c = this.camera.clone() as typeof this.camera
    c.aspect = aspect
    if (c instanceof THREE.OrthographicCamera) {
      c.right = c.top * aspect
      c.left = -c.right
    }
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
    const projected = this.boundsPoints(box)
      .map((v) => v.project(c))
      .map((v) => [(v.x + 1) / 2, (1 - v.y) / 2])
    const size = box.getSize(new THREE.Vector3()).toArray()
    return size.map((len, i) => {
      const bit = 1 << i
      const segments = projected.flatMap((a, j) => (j & bit ? [] : [{ a, b: projected[j | bit] }]))
      const dist = ({ a, b }: (typeof segments)[number]) => Math.hypot(a[0] + b[0] - 1, a[1] + b[1] - 1)
      return { ...segments.sort((a, b) => dist(b) - dist(a))[0], len, axis: 'XYZ'[i] }
    })
  }
  inRect(a: number[], b: number[]) {
    const el = this.canvas.getBoundingClientRect()
    this.camera.updateMatrixWorld()
    const box = new THREE.Box2().setFromPoints(
      [a, b].map((p) => new THREE.Vector2(p[0] - el.left, p[1] - el.top)),
    )
    const hits: Selection[] = []
    for (const [id, mesh] of this.partMeshes) {
      if (!mesh.visible) continue
      const projected = this.boundsPoints(mesh.geometry.boundingBox!)
        .map((v) => v.project(this.camera))
        .map((v) => new THREE.Vector2(((v.x + 1) * el.width) / 2, ((1 - v.y) * el.height) / 2))
      if (box.intersectsBox(new THREE.Box2().setFromPoints(projected)))
        hits.push(whole(this.partById.get(id)!))
    }
    return hits
  }
  highlightMany(items: Selection[]) {
    this.highlightSelection(items.at(-1) ?? null)
    for (const s of items.slice(0, -1)) {
      const g =
        s.kind === 'face'
          ? this.buildSelectionGeometry(s.faceIndices.map((i) => this.faces[i]))
          : full(s)
            ? this.partMeshes.get(s.partId)?.geometry
            : null
      if (!g) continue
      const m = new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({
          color: 0x31bdb2,
          opacity: 0.27,
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
        }),
      )
      m.userData.dispose = s.kind === 'face'
      this.multi.add(m)
    }
  }
  private applyPaint(paint: Paint) {
    const prev = this.currentPaint,
      changed = new Set<string>()
    for (const p of this.parts) if (prev.surfaces[p.id] !== paint.surfaces[p.id]) changed.add(p.id)
    if (prev.details !== paint.details) {
      for (const { target } of [...Object.values(prev.details), ...Object.values(paint.details)])
        changed.add(target.partId)
      this.topology.clearMarks()
    }
    for (const id of changed) {
      const p = this.partById.get(id)
      if (!p) continue
      const override = paint.surfaces[id],
        f = surface(p, paint),
        mesh = this.partMeshes.get(id)!
      this.partColor.set(id, f.color)
      this.topology.setBaseColor(id, f.color)
      if (override?.color) this.recoloredParts.add(id)
      else this.recoloredParts.delete(id)
      for (const face of this.faces.slice(p.faceStart, p.faceStart + p.faceCount)) {
        this.faceColor.delete(face.index)
        if (face.triCount)
          this.writeFaceColor(face, new THREE.Color(override?.color || face.color || p.color))
      }
      this.partPreset.set(id, f)
      setFinish(mesh, f)
    }
    for (const { target: s, color } of Object.values(paint.details)) {
      if (!this.partById.has(s.partId)) continue
      if (s.kind === 'face') {
        const face = this.faces[s.faceIndex]
        if (face?.partId === s.partId && face.triCount) {
          this.writeFaceColor(face, new THREE.Color(color))
          this.faceColor.set(face.index, color)
        }
      } else if (s.kind === 'edge' || s.kind === 'vertex') this.topology.paint(s, color)
    }
    this.currentPaint = paint
  }
  applyFrame(frame: Frame) {
    this.silent(() => {
      if (this.currentPaint !== frame.paint) this.applyPaint(frame.paint)
      const hide = new Set(frame.hidden)
      for (const [id, m] of this.partMeshes) {
        if (m.visible === hide.has(id)) {
          m.visible = !m.visible
          this.topology.setVisible(id, m.visible)
        }
      }
      const fit = this.computeFit()
      if (!fit) return
      this.clipBounds = new THREE.Sphere(fit.center, fit.radius)
      this.renderer.clippingPlanes = []
      if (frame.cut !== 'off') {
        const axis = 'XYZ'.indexOf(frame.cut)
        const cut = fit.box.min.getComponent(axis) + (fit.size.getComponent(axis) * frame.plane) / 100
        this.renderer.clippingPlanes = [new THREE.Plane(new THREE.Vector3().setComponent(axis, -1), cut)]
      }
      if (frame.camera) this.restoreCamera({ ...frame.camera, up: frame.up })
      else {
        this.cameraType(frame.up, false, 28, 1)
        this.setCameraPreset(views(frame)[0].dir!)
      }
      this.setLighting(frame.light)
    })
  }
  async waitTextures() {
    const jobs = [...this.partMeshes.values()]
      .map((m) => (m.material as THREE.Material).userData.ready as Promise<void> | undefined)
      .filter(Boolean)
    await Promise.all(jobs)
  }
  dominant() {
    return dominantPixel(this.readPixels('albedo', 128, 128), this.readPixels('mask', 128, 128))
  }
  private readPixels(id: ChannelId, w: number, h: number) {
    let pixels = new Uint8Array(0)
    this.renderChannel(id, w, h, (p) => {
      pixels = p as typeof pixels
    })
    return pixels
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      preserveDrawingBuffer: true,
      alpha: true,
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // Use the same linear lighting and sRGB output for both the canvas and exports.
    this.renderer.toneMapping = THREE.NoToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap

    this.scene.background = null

    this.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 10000)
    this.camera.position.set(3, 2, 3)

    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = false
    this.controls.dampingFactor = 0.08
    this.controls.screenSpacePanning = true
    this.controls.addEventListener('change', this.changed)

    this.renderer.setClearColor(0, 0)
    this.scene.add(this.multi, this.reflections, this.topology.guides, this.topology.ink, this.topology.bare)
    this.setupLights()
    this.animate()
  }

  private setupLights() {
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    this.scene.environment = this.envTexture
    this.scene.environmentIntensity = 0.85
    pmrem.dispose()

    const key = this.key
    key.position.set(4, 6.5, 5)
    key.castShadow = true
    key.shadow.mapSize.set(2048, 2048)
    key.shadow.bias = -0.0008
    key.shadow.normalBias = 0.02
    const d = 6
    key.shadow.camera.left = -d
    key.shadow.camera.right = d
    key.shadow.camera.top = d
    key.shadow.camera.bottom = -d
    key.shadow.camera.near = 0.5
    key.shadow.camera.far = 30
    this.scene.add(key)

    const fill = new THREE.DirectionalLight('#cddcff', 0.55)
    fill.position.set(-5, 2.5, 3)
    this.scene.add(fill)

    const rim = new THREE.DirectionalLight('#ffffff', 0.7)
    rim.position.set(-2, 3, -6)
    this.scene.add(rim)

    this.scene.add(new THREE.HemisphereLight('#ffffff', '#2a3038', 0.35))

    const ground = this.ground
    ground.rotation.x = -Math.PI / 2
    ground.receiveShadow = true
    ground.name = '__ground'
    this.scene.add(ground)
  }

  resize(w: number, h: number) {
    if (w < 1 || h < 1) return
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.syncProjection()
    this.targets?.beauty.setSize(w, h)
    if (this.targets) {
      for (const t of Object.values(this.targets)) t.setSize(w, h)
    }
  }

  clear() {
    this.currentPaint = emptyPaint()
    this.clearMirrors()
    this.clearHighlight()
    this.clipBounds = null
    for (const mesh of this.partMeshes.values()) {
      this.scene.remove(mesh)
      mesh.geometry.dispose()
      ;(mesh.material as THREE.MeshPhysicalMaterial).map?.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    this.partMeshes.clear()
    for (const mat of this.maskMaterials.values()) mat.dispose()
    this.maskMaterials.clear()
    this.partById.clear()
    this.recoloredParts.clear()
    this.topology.clear()
    this.partData.clear()
    this.faceColor.clear()
    this.partColor.clear()
    this.partPreset.clear()
    this.clusterOfFace.clear()
    this.clusterById.clear()
    this.clusteredParts.clear()
    this.cameraCandidates = []
    this.parts = []
    this.faces = []
  }

  load(parsed: ParsedModel) {
    this.clear()
    this.faces = parsed.data.faces
    this.parts = parsed.data.parts

    for (const part of this.parts) {
      const geoData = parsed.geometryByPart.get(part.id)
      if (!geoData) continue

      this.partById.set(part.id, part)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(geoData.position, 3))
      if (geoData.normal) {
        geometry.setAttribute('normal', new THREE.BufferAttribute(geoData.normal, 3))
      } else {
        geometry.computeVertexNormals()
      }

      const vCount = geoData.position.length / 3
      const colors = new Float32Array(vCount * 3)
      const base = new THREE.Color(part.color)
      for (let i = 0; i < vCount; i++) {
        colors[i * 3] = base.r
        colors[i * 3 + 1] = base.g
        colors[i * 3 + 2] = base.b
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      if (!part.triCount) {
        // Wire/point-only leaves have no triangles, but still participate in fit.
        for (const array of [geoData.vertices, geoData.edgePoints]) {
          if (array.length)
            geometry.boundingBox!.union(
              new THREE.Box3().setFromBufferAttribute(new THREE.BufferAttribute(array, 3)),
            )
        }
        geometry.boundingBox!.getBoundingSphere(geometry.boundingSphere!)
      }

      // 按 occt 给的颜色粗判材质：深灰/无饱和当金属，高饱和当塑料
      const preset = guessPresetByColor(part.color)
      this.partPreset.set(part.id, preset)

      const material = new THREE.MeshPhysicalMaterial({
        vertexColors: true,
        roughness: preset.roughness,
        metalness: preset.metalness,
        clearcoat: preset.clearcoat,
        clearcoatRoughness: preset.clearcoatRoughness,
        envMapIntensity: 1.0,
        side: THREE.DoubleSide,
      })

      const mesh = new THREE.Mesh(geometry, material)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.userData.partId = part.id
      this.scene.add(mesh)
      this.partMeshes.set(part.id, mesh)

      const maskColor = new THREE.Color().setHex(maskCode(part.meshIndex), THREE.LinearSRGBColorSpace)
      this.maskMaterials.set(
        part.id,
        new THREE.MeshBasicMaterial({ color: maskColor, side: THREE.DoubleSide, toneMapped: false }),
      )

      this.partData.set(part.id, geoData)
      this.partColor.set(part.id, part.color)
      this.topology.add(
        part.id,
        geoData,
        part.triCount ? null : geoData.edgePoints.length ? 'edge' : 'vertex',
        part.color,
      )
      for (const face of this.faces.slice(part.faceStart, part.faceStart + part.faceCount)) {
        if (face.triCount && face.color && face.color !== part.color)
          this.writeFaceColor(face, new THREE.Color(face.color))
      }
    }
    this.topology.setMode(this.mode)
    this.fitCamera()
  }

  /**
   * 计算包围球与「刚好装下」的相机距离。
   * 距离公式：radius / sin(min(vFov, hFov) / 2) * 1.16
   * aspect 可覆盖，取景打分固定用 1（方形离屏图）保证覆盖率的物理含义稳定。
   */
  private computeFit(aspectOverride?: number): {
    box: THREE.Box3
    size: THREE.Vector3
    center: THREE.Vector3
    radius: number
    dist: number
  } | null {
    const box = new THREE.Box3()
    let has = false
    for (const mesh of this.partMeshes.values()) {
      if (!mesh.visible) continue
      const b = new THREE.Box3().setFromObject(mesh)
      if (!b.isEmpty()) {
        box.union(b)
        has = true
      }
    }
    if (!has) {
      // 全部部件被隐藏时退回全量包围盒，避免取景直接失效
      for (const mesh of this.partMeshes.values()) {
        const b = new THREE.Box3().setFromObject(mesh)
        if (!b.isEmpty()) {
          box.union(b)
          has = true
        }
      }
    }
    if (!has) return null

    const size = box.getSize(new THREE.Vector3())
    const center = box.getCenter(new THREE.Vector3())
    const radius = Math.max(size.length() * 0.5, 0.001)
    const aspect = aspectOverride ?? (this.camera.aspect || 1)
    const vFov = (this.camera.fov * Math.PI) / 180
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect)
    const dist = (radius / Math.sin(Math.min(vFov, hFov) / 2)) * 1.16

    return { box, size, center, radius, dist }
  }

  // A fixed near/far pair from the last preset clips the front face on zoom-in
  // and the entire model on zoom-out. Reuse cached bounds on control changes.
  private updateClipPlanes = () => {
    if (!this.clipBounds) return
    const depth = this.eyeToCenter
      .subVectors(this.clipBounds.center, this.camera.position)
      .dot(this.camera.getWorldDirection(this.viewDirection))
    const { near, far } = cameraClipRange(depth, this.clipBounds.radius)
    if (this.camera.near === near && this.camera.far === far) return
    this.camera.near = near
    this.camera.far = far
    this.syncProjection()
  }

  fitCamera() {
    const fit = this.computeFit()
    if (!fit) return
    const { box, size, center, radius, dist } = fit
    this.clipBounds = new THREE.Sphere(center, radius)

    const dir = new THREE.Vector3(1, 0.62, 1).normalize()
    this.camera.position.copy(center.clone().add(dir.multiplyScalar(dist)))
    this.controls.target.copy(center)
    this.controls.update()
    this.updateClipPlanes()

    const ground = this.scene.getObjectByName('__ground')
    if (ground) ground.position.y = box.min.y - size.y * 0.002
  }

  setCameraPreset(dir: [number, number, number]) {
    const fit = this.computeFit(1)
    if (!fit) return
    const { center, dist } = fit
    this.camera.zoom = 1
    if (this.camera instanceof THREE.OrthographicCamera)
      this.camera.top = dist * Math.tan((this.camera.fov * Math.PI) / 360)
    this.syncProjection()
    const d = new THREE.Vector3(dir[0], dir[1], dir[2])
    if (d.lengthSq() < 1e-12) d.set(0, 0, 1)
    d.normalize()
    this.camera.position.copy(center.clone().add(d.multiplyScalar(dist)))
    this.controls.target.copy(center)
    this.controls.update()
    this.updateClipPlanes()
  }

  /** 当前相机姿态，写进条件包 metadata。 */
  getCameraState(): CameraState {
    const p = this.camera.position
    const t = this.controls.target
    return {
      position: p.toArray(),
      up: this.camera.up.toArray(),
      zoom: this.camera.zoom,
      projection: this.camera instanceof THREE.OrthographicCamera ? 'orthographic' : 'perspective',
      height: this.camera instanceof THREE.OrthographicCamera ? this.camera.top * 2 : undefined,
      target: t.toArray(),
      fov: this.camera.fov,
      near: this.camera.near,
      far: this.camera.far,
    }
  }

  setCameraCandidates(list: CameraCandidate[]) {
    this.cameraCandidates = list.map((c) => ({
      id: c.id,
      label: c.label,
      dir: [c.dir[0], c.dir[1], c.dir[2]] as [number, number, number],
      score: c.score,
      coverage: c.coverage,
    }))
  }

  getCameraCandidates(): CameraCandidate[] {
    return this.cameraCandidates.map((c) => ({
      id: c.id,
      label: c.label,
      dir: [c.dir[0], c.dir[1], c.dir[2]] as [number, number, number],
      score: c.score,
      coverage: c.coverage,
    }))
  }

  /**
   * 取景打分：把相机临时摆到 dir 方向，渲染 size×size 纯白剪影，
   * 统计非黑像素占比（coverage）与二值轮廓周长（perimeter）。
   * 全程同步完成并在 finally 里还原相机/材质/背景。
   */
  scoreDirection(dir: [number, number, number], size = 256): DirectionScore {
    const fit = this.computeFit(1)
    if (!fit) return { coverage: 0, contour: 0 }

    const { center, radius, dist } = fit
    const savedPos = this.camera.position.clone()
    const savedQuat = this.camera.quaternion.clone()
    const savedAspect = this.camera.aspect
    const savedNear = this.camera.near
    const savedFar = this.camera.far

    const target = new THREE.Vector3(dir[0], dir[1], dir[2])
    if (target.lengthSq() < 1e-12) target.set(0, 0, 1)
    target.normalize()

    this.camera.aspect = 1
    this.camera.position.copy(center.clone().add(target.clone().multiplyScalar(dist)))
    const clip = cameraClipRange(dist, radius)
    this.camera.near = clip.near
    this.camera.far = clip.far
    this.camera.lookAt(center)
    this.syncProjection()

    const rt = new THREE.WebGLRenderTarget(size, size, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.UnsignedByteType,
      colorSpace: THREE.NoColorSpace,
    })

    const prevBg = this.scene.background
    const prevOverride = this.scene.overrideMaterial
    const ground = this.scene.getObjectByName('__ground')
    const groundVisible = ground?.visible ?? true
    const hlVisible = this.highlight?.visible ?? false
    const edgeVisible = this.highlightEdge?.visible ?? false

    const restoreLayers = this.isolateChannel('silhouette')
    if (ground) ground.visible = false
    if (this.highlight) this.highlight.visible = false
    if (this.highlightEdge) this.highlightEdge.visible = false
    this.scene.overrideMaterial = this.silhouetteMaterial
    this.scene.background = SILHOUETTE_BG

    try {
      this.renderer.setRenderTarget(rt)
      this.renderer.clear()
      this.renderer.render(this.scene, this.camera)
      this.renderer.setRenderTarget(null)

      const pixels = new Uint8Array(size * size * 4)
      this.renderer.readRenderTargetPixels(rt, 0, 0, size, size, pixels)
      const stats = analyzeSilhouette(pixels, size)
      return {
        coverage: stats.coverage,
        contour: contourScore(stats.perimeter, stats.area),
      }
    } finally {
      restoreLayers()
      this.renderer.setRenderTarget(null)
      this.scene.overrideMaterial = prevOverride
      this.scene.background = prevBg
      if (ground) ground.visible = groundVisible
      this.scene.background = prevBg
      if (this.highlight) this.highlight.visible = hlVisible
      if (this.highlightEdge) this.highlightEdge.visible = edgeVisible
      this.camera.position.copy(savedPos)
      this.camera.quaternion.copy(savedQuat)
      this.camera.aspect = savedAspect
      this.camera.near = savedNear
      this.camera.far = savedFar
      this.syncProjection()
      rt.dispose()
    }
  }

  setNavigationMode(mode: 'rotate' | 'pan') {
    this.controls.mouseButtons.LEFT = mode === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE
    this.controls.touches.ONE = mode === 'pan' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE
  }

  /** Disable camera input and return its previous state while reference channels are captured. */
  setInteractionEnabled(enabled: boolean): boolean {
    const wasEnabled = this.controls.enabled
    this.controls.enabled = enabled
    return wasEnabled
  }

  setPickMode(mode: PickMode) {
    if (this.mode === mode) return
    this.mode = mode
    this.clearHighlight()
    this.topology.setMode(mode)
  }

  pick(clientX: number, clientY: number, smooth = false): Selection | null {
    const { left, top, width, height } = this.canvas.getBoundingClientRect()
    if (!width || !height) return null
    const x = clientX - left,
      y = clientY - top
    this.camera.updateMatrixWorld()
    const meshes = [...this.partMeshes.values()].filter(
      (mesh) => mesh.visible && mesh.geometry.getAttribute('position').count,
    )
    const ray = new THREE.Raycaster(),
      ndc = new THREE.Vector2(),
      world = new THREE.Vector3()
    const firstHit = (u: number, v: number) => {
      ray.setFromCamera(ndc.set(u, v), this.camera)
      // Raycaster's limits are ray distances, not camera-space Z.
      const cos = -world.copy(ray.ray.direction).transformDirection(this.camera.matrixWorldInverse).z
      ray.near = this.camera.near / cos
      ray.far = this.camera.far / cos
      return ray
        .intersectObjects(meshes, false)
        .find((h) => this.renderer.clippingPlanes.every((p) => p.distanceToPoint(h.point) >= 0))
    }
    if (this.mode === 'edge' || this.mode === 'vertex') {
      const vp = new THREE.Matrix4().multiplyMatrices(
        this.camera.projectionMatrix,
        this.camera.matrixWorldInverse,
      )
      const candidates = [...this.partData].filter(([id]) => this.partMeshes.get(id)?.visible)
      return pickFeature(this.mode, candidates, vp.elements, width, height, x, y, (u, v, z) => {
        const hit = firstHit(u, v)
        if (!hit) return true
        // Compare linear eye distances: a constant tolerance in NDC can let
        // features on the far side win when inspecting fine geometry up close.
        const { near, far, matrixWorldInverse } = this.camera
        const featureDepth =
          this.camera instanceof THREE.OrthographicCamera
            ? near + ((far - near) * (z + 1)) / 2
            : (2 * near * far) / (far + near - z * (far - near))
        const surfaceDepth = -world.copy(hit.point).applyMatrix4(matrixWorldInverse).z
        return featureDepth <= surfaceDepth + Math.max(surfaceDepth, this.clipBounds?.radius ?? 0) * 1e-6
      })
    }
    const hit = firstHit((x * 2) / width - 1, 1 - (y * 2) / height)
    if (!hit || hit.faceIndex == null) return null
    const partId = hit.object.userData.partId as string,
      part = this.partById.get(partId)!
    if (this.mode === 'solid') return part.kind === 'solid' ? { kind: 'solid', partId } : null
    const local = this.partData.get(partId)!.triangleFace[hit.faceIndex],
      face = this.faces[part.faceStart + local]
    if (!face || face.partId !== partId) return null
    const cluster = smooth ? this.getClusterForFace(face.index) : null
    return { kind: 'face', partId, faceIndex: face.index, faceIndices: cluster?.faceIndices ?? [face.index] }
  }

  clearHighlight() {
    for (const obj of this.multi.children) {
      const m = obj as THREE.Mesh<THREE.BufferGeometry, THREE.Material>
      m.material.dispose()
      if (m.userData.dispose) m.geometry.dispose()
    }
    this.multi.clear()
    this.topology.select(null)
    if (this.highlight) {
      this.scene.remove(this.highlight)
      if (this.highlight.userData.ownsGeometry) this.highlight.geometry.dispose()
      ;(this.highlight.material as THREE.Material).dispose()
      this.highlight = null
    }
    if (this.highlightEdge) {
      this.scene.remove(this.highlightEdge)
      this.highlightEdge.geometry.dispose()
      ;(this.highlightEdge.material as THREE.Material).dispose()
      this.highlightEdge = null
    }
  }

  /** Most edits use native CAD entities. Only group smooth faces for a part
   * when the user first asks for a smooth selection on that occurrence. */
  private ensurePartClusters(partId: string) {
    if (this.clusteredParts.has(partId)) return
    const p = this.partById.get(partId),
      geometry = this.partData.get(partId)
    if (!p || !geometry) return
    const partFaces = this.faces.slice(p.faceStart, p.faceStart + p.faceCount)
    const result = buildFaceClusters({
      partId,
      position: geometry.position,
      triangleFace: geometry.triangleFace,
      globalFaceOfLocal: partFaces.map((face) => face.index),
    })
    for (const c of result.clusters) this.clusterById.set(c.id, c)
    for (const [face, cluster] of result.clusterOfFace) this.clusterOfFace.set(face, cluster)
    this.clusteredParts.add(partId)
  }

  getClusterForFace(faceIndex: number): FaceCluster | null {
    const face = this.faces[faceIndex]
    if (!face) return null
    this.ensurePartClusters(face.partId)
    const id = this.clusterOfFace.get(faceIndex)
    return id ? (this.clusterById.get(id) ?? null) : null
  }

  getClusterFaces(clusterId: string): FaceInfo[] {
    this.ensurePartClusters(clusterId.slice(0, clusterId.lastIndexOf(':c')))
    return this.clusterById.get(clusterId)?.faceIndices.map((i) => this.faces[i]) ?? []
  }

  getClusterStats() {
    for (const part of this.parts) this.ensurePartClusters(part.id)
    return { faces: this.faces.length, clusters: this.clusterById.size }
  }

  /**
   * 按面列表拼一段高亮几何。
   *
   * 注意 position 是「每三角形 9 个 float」（3 顶点 × xyz），不是每三角形 3 个——
   * 早前这里按 3 计算，导致起点落在某个三角形中间、长度只有应取的三分之一，
   * 高亮几何由「跨三角形的零碎顶点」拼成，视觉上就是一堆乱飞的小片。
   */
  private buildSelectionGeometry(faces: FaceInfo[]): THREE.BufferGeometry | null {
    const parts = new Map<string, SelectionPartInfo>()
    const positions = new Map<string, Float32Array>()
    for (const face of faces) {
      const part = this.partById.get(face.partId)
      const pd = this.partData.get(face.partId)
      if (!part || !pd || parts.has(face.partId)) continue
      parts.set(face.partId, { triStart: part.triStart, positionLength: pd.position.length })
      positions.set(face.partId, pd.position)
    }

    const gathered = gatherSelectionPositions(
      faces.map((f) => ({
        index: f.index,
        partId: f.partId,
        triStart: f.triStart,
        triCount: f.triCount,
      })),
      parts,
      positions,
    )

    if (gathered.failed.length > 0) {
      // 不上抛（会在点击事件里炸成"点了没反应"），但也不静默：console 带原始错误，
      // 界面由 onHighlightWarning 显示一句原因
      console.warn(describeHighlightWarn(faces.length, gathered.failed.length), gathered.failed)
      this.onHighlightWarning?.(describeHighlightFailure(faces.length, gathered.failed.length))
    }

    if (!gathered.positions) return null

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(gathered.positions, 3))
    geo.computeBoundingSphere()
    // 边线对几千个三角形还便宜，整簇上万就跳过，避免点一下卡住
    if (gathered.triangles > 20000) geo.userData.skipEdges = true
    return geo
  }

  highlightSelection(s: Selection | null) {
    this.clearHighlight()
    if (!s) return
    if (s.kind === 'vertex' || s.kind === 'edge') {
      this.topology.select(s)
      return
    }
    const p = this.partById.get(s.partId)
    if (!p) return
    if (!p.triCount) {
      this.topology.selectBare(p.id)
      return
    }
    // A whole-body selection can reuse its mesh instead of copying every triangle.
    const geo =
      s.kind === 'face'
        ? this.buildSelectionGeometry(s.faceIndices.map((i) => this.faces[i]))
        : this.partMeshes.get(p.id)?.geometry
    if (!geo) return

    const mat = new THREE.MeshBasicMaterial({
      color: '#f1973d',
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    })
    const hl = new THREE.Mesh(geo, mat)
    hl.renderOrder = 5
    hl.userData.isHighlight = true
    hl.userData.ownsGeometry = s.kind === 'face'
    this.scene.add(hl)
    this.highlight = hl

    if (!geo.userData.skipEdges && (s.kind === 'face' || p.triCount <= 20000)) {
      const edgeGeo = new THREE.EdgesGeometry(geo, 25)
      const edgeMat = new THREE.LineBasicMaterial({ color: '#ffb968' })
      const lines = new THREE.LineSegments(edgeGeo, edgeMat)
      lines.renderOrder = 6
      lines.userData.isHighlight = true
      this.scene.add(lines)
      this.highlightEdge = lines
    }
  }

  private writeFaceColor(face: FaceInfo, c: THREE.Color) {
    const attr = this.partMeshes.get(face.partId)!.geometry.getAttribute('color') as THREE.BufferAttribute
    const { start, count } = faceFloatRange(face, this.partById.get(face.partId)!.triStart, attr.array.length)
    for (let i = start; i < start + count; i += 3) {
      attr.array[i] = c.r
      attr.array[i + 1] = c.g
      attr.array[i + 2] = c.b
    }
    attr.addUpdateRange(start, count)
    attr.needsUpdate = true
  }

  selectionColor(s: Selection) {
    const base = this.partColor.get(s.partId) ?? '#b9c0c8'
    if (s.kind === 'vertex' || s.kind === 'edge') return this.topology.color(s) ?? base
    if (s.kind === 'face')
      return (
        this.faceColor.get(s.faceIndex) ??
        (!this.recoloredParts.has(s.partId) ? this.faces[s.faceIndex]?.color : null) ??
        base
      )
    return base
  }

  paint(s: Selection | null, hex: string) {
    if (!s || !this.partMeshes.get(s.partId)?.visible) return
    if (s.kind === 'vertex' || s.kind === 'edge') {
      this.topology.paint(s, hex)
      return
    }
    const color = new THREE.Color(hex)
    if (s.kind === 'face') {
      for (const i of s.faceIndices) {
        this.writeFaceColor(this.faces[i], color)
        this.faceColor.set(i, hex)
      }
      return
    }
    const part = this.partById.get(s.partId)!
    this.partColor.set(part.id, hex)
    this.recoloredParts.add(part.id)
    this.topology.setBaseColor(part.id, hex)
    for (let i = part.faceStart; i < part.faceStart + part.faceCount; i++)
      if (!this.faceColor.has(i)) this.writeFaceColor(this.faces[i], color)
  }

  setPartVisible(partId: string, visible: boolean) {
    const mesh = this.partMeshes.get(partId)
    if (!mesh || mesh.visible === visible) return
    mesh.visible = visible
    this.topology.setVisible(partId, visible)
    const fit = this.computeFit()
    this.clipBounds = fit ? new THREE.Sphere(fit.center, fit.radius) : null
    this.updateClipPlanes()
  }

  /** 套用材质预设到整个部件（物理材质，含 clearcoat） */
  setPartMaterial(partId: string, preset: MaterialPreset) {
    const mesh = this.partMeshes.get(partId)
    if (!mesh) return
    const mat = mesh.material as THREE.MeshPhysicalMaterial
    mat.roughness = preset.roughness
    mat.metalness = preset.metalness
    mat.clearcoat = preset.clearcoat
    mat.clearcoatRoughness = preset.clearcoatRoughness
    mat.needsUpdate = true
    this.partPreset.set(partId, preset)
  }

  getPartPreset(partId: string): MaterialPreset | null {
    return this.partPreset.get(partId) ?? null
  }

  /**
   * 读部件当前的材质真值（渲染器实际状态，不是 UI state）。
   * 提示词必须从这里取，否则 state 与渲染器一旦不同步，写出来的颜色就是错的。
   */
  getPartMaterialInfo(partId: string): { color: string; roughness: number; metalness: number } | null {
    const mesh = this.partMeshes.get(partId)
    if (!mesh) return null
    const mat = mesh.material as THREE.MeshPhysicalMaterial
    return {
      color: this.partColor.get(partId) ?? '#b9c0c8',
      roughness: mat.roughness,
      metalness: mat.metalness,
    }
  }

  /** Physical parameters are part-scoped; the UI only enables them for whole-part selections. */
  setPartSurface(partId: string, opts: { roughness?: number; metalness?: number }) {
    const mesh = this.partMeshes.get(partId)
    if (!mesh) return
    this.partPreset.delete(partId)
    const mat = mesh.material as THREE.MeshPhysicalMaterial
    if (opts.roughness != null) mat.roughness = opts.roughness
    if (opts.metalness != null) mat.metalness = opts.metalness
    mat.needsUpdate = true
  }

  shareColors(id: string) {
    const a = this.partMeshes.get(id)!.geometry.getAttribute('color')
    return Uint8Array.from(a.array, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255))
  }
  getStats() {
    let tris = 0
    for (const p of this.parts) tris += p.triCount
    return { parts: this.parts.length, faces: this.faces.length, triangles: tris }
  }

  private animate = () => {
    this.raf = requestAnimationFrame(this.animate)
    if (this.controls.enabled) this.controls.update()
    this.renderer.setRenderTarget(null)
    this.renderer.render(this.scene, this.camera)
  }

  private isolateChannel(channel: ChannelId | 'silhouette') {
    const { guides, ink, bare } = this.topology
    const previous = [guides.visible, ink.visible, bare.visible]
    this.multi.visible = false
    this.reflections.visible = channel === 'beauty'
    guides.visible = false
    ink.visible = bare.visible = channel === 'albedo' || channel === 'beauty'
    return () => {
      this.multi.visible = true
      this.reflections.visible = true
      ;[guides.visible, ink.visible, bare.visible] = previous
    }
  }

  /** 单通道离屏渲染，返回 dataURL */
  renderChannel(channel: ChannelId, w = 1024, h = 1024, read?: (p: Uint8Array) => void): string {
    const prevBg = this.scene.background
    if (channel !== 'beauty') this.scene.background = new THREE.Color(0)
    const savedPos = this.camera.position.clone()
    const savedTarget = this.controls.target.clone()
    const savedAspect = this.camera.aspect

    this.camera.aspect = w / h
    this.syncProjection()

    const rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.UnsignedByteType,
      colorSpace:
        channel === 'normal' || channel === 'depth' || channel === 'mask' || channel === 'edge'
          ? THREE.NoColorSpace
          : THREE.SRGBColorSpace,
    })

    const prevOverride = this.scene.overrideMaterial
    const groundVisible = this.scene.getObjectByName('__ground')?.visible ?? false
    const hlVisible = this.highlight?.visible ?? false
    const edgeVisible = this.highlightEdge?.visible ?? false
    const restoreLayers = this.isolateChannel(channel)

    if (this.highlight) this.highlight.visible = false
    if (this.highlightEdge) this.highlightEdge.visible = false

    let restore: Array<() => void> = []

    try {
      if (channel === 'depth') {
        const ground = this.scene.getObjectByName('__ground')
        if (ground) ground.visible = false
        const depthMat = new THREE.ShaderMaterial({
          side: THREE.DoubleSide,
          uniforms: {
            uNear: { value: this.camera.near },
            uFar: { value: this.camera.far },
          },
          clipping: true,
          vertexShader: `
            #include <clipping_planes_pars_vertex>
            varying float vViewZ;
            void main() {
              vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
              vViewZ = -mvPosition.z;
              #include <clipping_planes_vertex>
              gl_Position = projectionMatrix * mvPosition;
            }
          `,
          fragmentShader: `
            #include <clipping_planes_pars_fragment>
            uniform float uNear;
            uniform float uFar;
            varying float vViewZ;
            void main() {
              #include <clipping_planes_fragment>
              float d = clamp((vViewZ - uNear) / (uFar - uNear), 0.0, 1.0);
              gl_FragColor = vec4(vec3(1.0-d), 1.0);
            }
          `,
        })
        this.scene.overrideMaterial = depthMat
        restore.push(() => {
          if (ground) ground.visible = groundVisible
          depthMat.dispose()
        })
      } else if (channel === 'normal') {
        const ground = this.scene.getObjectByName('__ground')
        if (ground) ground.visible = false
        const normalMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide })
        this.scene.overrideMaterial = normalMat
        restore.push(() => normalMat.dispose())
        restore.push(() => {
          if (ground) ground.visible = groundVisible
        })
      } else if (channel === 'mask') {
        const ground = this.scene.getObjectByName('__ground')
        if (ground) ground.visible = false
        for (const [pid, mesh] of this.partMeshes) {
          const maskMat = this.maskMaterials.get(pid)
          if (!maskMat) continue
          const orig = mesh.material
          mesh.material = maskMat
          restore.push(() => {
            mesh.material = orig
          })
        }
        this.scene.background = new THREE.Color('#000000')
        restore.push(() => {
          if (ground) ground.visible = groundVisible
          this.scene.background = null
        })
      } else if (channel === 'albedo') {
        const ground = this.scene.getObjectByName('__ground')
        if (ground) ground.visible = false
        this.scene.background = new THREE.Color('#000000')
        for (const mesh of this.partMeshes.values()) {
          const orig = mesh.material
          const basic = new THREE.MeshBasicMaterial({
            vertexColors: true,
            side: THREE.DoubleSide,
          })
          mesh.material = basic
          restore.push(() => {
            mesh.material = orig
            basic.dispose()
          })
        }
        restore.push(() => {
          if (ground) ground.visible = groundVisible
          this.scene.background = null
        })
      } else if (channel === 'edge') {
        const ground = this.scene.getObjectByName('__ground')
        if (ground) ground.visible = false
        const normalMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide })
        this.scene.overrideMaterial = normalMat
        restore.push(() => normalMat.dispose())
        restore.push(() => {
          if (ground) ground.visible = groundVisible
        })
      }

      this.renderer.setRenderTarget(rt)
      this.renderer.clear()
      this.renderer.render(this.scene, this.camera)
      this.renderer.setRenderTarget(null)

      const pixels = new Uint8Array(w * h * 4)
      this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, pixels)

      if (read) {
        read(pixels)
        return ''
      }
      const url = channel === 'edge' ? sobelFromPixels(pixels, w, h) : pixelsToDataURL(pixels, w, h)

      return url
    } finally {
      this.scene.overrideMaterial = prevOverride
      for (const fn of restore) fn()
      this.scene.background = prevBg
      if (this.highlight) this.highlight.visible = hlVisible
      if (this.highlightEdge) this.highlightEdge.visible = edgeVisible
      restoreLayers()
      this.camera.position.copy(savedPos)
      this.controls.target.copy(savedTarget)
      this.camera.aspect = savedAspect
      this.syncProjection()
      this.renderer.setRenderTarget(null)
      rt.dispose()
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf)
    this.clear()
    this.controls.removeEventListener('change', this.changed)
    this.controls.dispose()
    this.silhouetteMaterial.dispose()
    this.envTexture?.dispose()
    this.key.shadow.dispose()
    this.customEnvironment?.dispose()
    this.ground.geometry.dispose()
    this.ground.material.dispose()
    this.renderer.resetState()
    this.renderer.dispose()
  }
}

const SILHOUETTE_BG = new THREE.Color('#000000')

/**
 * 统计剪影：面积 = 亮像素数；周长 = 亮像素中「邻居里有暗像素」的数量
 * （四邻域，画面边缘的亮像素也算边界）。像素顺序是 GL 的自下而上，
 * 但面积/周长都是与朝向无关的统计量，无需翻转。
 */
export function analyzeSilhouette(
  pixels: Uint8Array,
  size: number,
): { area: number; perimeter: number; coverage: number } {
  const total = size * size
  const lit = new Uint8Array(total)
  let area = 0
  for (let i = 0; i < total; i++) {
    const o = i * 4
    const lum = pixels[o] * 0.299 + pixels[o + 1] * 0.587 + pixels[o + 2] * 0.114
    if (lum > 16) {
      lit[i] = 1
      area++
    }
  }
  if (area === 0) return { area: 0, perimeter: 0, coverage: 0 }

  let perimeter = 0
  for (let y = 0; y < size; y++) {
    const row = y * size
    for (let x = 0; x < size; x++) {
      const i = row + x
      if (!lit[i]) continue
      if (x === 0 || y === 0 || x === size - 1 || y === size - 1) {
        perimeter++
        continue
      }
      if (!lit[i - 1] || !lit[i + 1] || !lit[i - size] || !lit[i + size]) perimeter++
    }
  }

  return { area, perimeter, coverage: area / total }
}

function pixelsToDataURL(pixels: Uint8Array, w: number, h: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(w, h)
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * w * 4
    const dst = y * w * 4
    for (let x = 0; x < w * 4; x++) {
      img.data[dst + x] = pixels[src + x]
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvas.toDataURL('image/png')
}

function sobelFromPixels(pixels: Uint8Array, w: number, h: number): string {
  const gray = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * w * 4
    for (let x = 0; x < w; x++) {
      const i = src + x * 4
      gray[y * w + x] = (pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114) / 255
    }
  }

  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  const ctx = out.getContext('2d')!
  const img = ctx.createImageData(w, h)

  const gx = [-1, 0, 1, -2, 0, 2, -1, 0, 1]
  const gy = [-1, -2, -1, 0, 0, 0, 1, 2, 1]

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let sx = 0
      let sy = 0
      let k = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = gray[(y + dy) * w + (x + dx)]
          sx += v * gx[k]
          sy += v * gy[k]
          k++
        }
      }
      const mag = Math.min(1, Math.sqrt(sx * sx + sy * sy) * 2.2)
      const c = mag > 0.18 ? 255 : 0
      const o = (y * w + x) * 4
      img.data[o] = c
      img.data[o + 1] = c
      img.data[o + 2] = c
      img.data[o + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return out.toDataURL('image/png')
}
