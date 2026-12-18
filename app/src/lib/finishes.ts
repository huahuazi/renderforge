import * as THREE from 'three'
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js'
import type { Finish } from './studio'
import type { MaterialPreset } from '../types'

export function readEnvironment(hdr: string) {
  const bytes = Uint8Array.from(atob(hdr.split(',')[1]), (c) => c.charCodeAt(0))
  const data = new RGBELoader().parse(bytes.buffer)
  const tex = new THREE.DataTexture(
    data.data.slice(),
    data.width,
    data.height,
    THREE.RGBAFormat,
    THREE.HalfFloatType,
  )
  tex.colorSpace = THREE.LinearSRGBColorSpace
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.flipY = true
  tex.needsUpdate = true
  return tex
}
function uv(g: THREE.BufferGeometry) {
  if (g.getAttribute('uv')) return
  const pos = g.getAttribute('position'),
    n = g.getAttribute('normal'),
    attr = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2),
    b = g.boundingBox!,
    scale = 1 / Math.max(...b.getSize(new THREE.Vector3()).toArray(), 0.0001)
  for (let i = 0; i < pos.count; i++) {
    const x = Math.abs(n.getX(i)),
      y = Math.abs(n.getY(i)),
      z = Math.abs(n.getZ(i))
    attr.setXY(
      i,
      (x > y && x > z ? pos.getZ(i) - b.min.z : pos.getX(i) - b.min.x) * scale,
      (y > x && y > z ? pos.getZ(i) - b.min.z : pos.getY(i) - b.min.y) * scale,
    )
  }
  g.setAttribute('uv', attr)
}
function grain(id: string) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const ctx = canvas.getContext('2d')!,
    img = ctx.createImageData(256, 256)
  for (let i = 0; i < 65536; i++) {
    const x = i % 256,
      y = i >> 8,
      n = Math.sin(x * 327 + y * 183) * 0.5 + 0.5,
      t = y + Math.sin(0.03 * x + y * 0.03) * 5 + Math.sin(0.077 * x) * 1.8
    const value =
      id === 'wood'
        ? 190 + 32 * Math.cos(t * 0.46) + 17 * Math.sin(t * 2.1) + 15 * n
        : id === 'marble'
          ? 225 + 25 * Math.sin((t + x * 0.3) * 0.11)
          : id === 'canvas'
            ? 204 + 22 * (Math.sin(x * 1.6) + Math.sin(y * 1.6))
            : id === 'leather'
              ? 200 + 55 * n
              : 229 + 12 * Math.sin(y * 42) + 13 * n
    img.data.set([value, value, value, 255], i * 4)
  }
  ctx.putImageData(img, 0, 0)
  return new THREE.CanvasTexture(canvas)
}
export function setFinish(mesh: THREE.Mesh, f: MaterialPreset & Finish) {
  const mat = mesh.material as THREE.MeshPhysicalMaterial
  Object.assign(mat, {
    metalness: f.metalness,
    roughness: f.roughness,
    clearcoat: f.clearcoat,
    clearcoatRoughness: f.clearcoatRoughness,
  })
  const glass = f.id.includes('glass') || f.id.startsWith('acrylic')
  mat.transmission = glass ? (f.id.includes('frosted') ? 0.58 : 0.9) : 0
  mat.ior = 1.49
  mat.thickness = glass ? 0.4 : 0
  const brush = f.id.startsWith('brushed')
  mat.anisotropy = brush ? 0.7 : 0
  mat.anisotropyRotation = ((f.grain || 0) * Math.PI) / 180
  const textureId = f.texture || (['wood', 'leather', 'canvas', 'marble'].includes(f.id) || brush ? f.id : '')
  if (mat.userData.textureId !== textureId) {
    mat.map?.dispose()
    mat.map = null
    mat.userData.ready = undefined
    mat.bumpMap = null
    mat.userData.textureId = textureId
    if (textureId) {
      uv(mesh.geometry)
      let map: THREE.Texture
      if (f.texture) {
        const image = new Image()
        image.src = f.texture
        map = new THREE.Texture(image)
        mat.userData.ready = image.decode().then(() => {
          map.needsUpdate = true
        })
        mat.userData.ready.catch(() => {})
      } else map = grain(textureId)
      map.wrapS = map.wrapT = THREE.RepeatWrapping
      map.colorSpace = THREE.SRGBColorSpace
      map.center.set(0.5, 0.5)
      mat.map = map
      mat.bumpMap = map
      mat.bumpScale = 0.02
    }
  }
  if (mat.map) mat.map.rotation = mat.anisotropyRotation
  mat.needsUpdate = true
}
