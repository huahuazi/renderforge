// Bundled as text into the offline, customer-facing HTML, with a local import map.
import * as THREE from 'three'
import { OrbitControls } from 'controls'
import { RoomEnvironment } from 'environment'
const $ = (id) => document.getElementById(id)
const product = JSON.parse($('product').textContent)
document.querySelector('b').textContent = product.name
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
function init() {
  const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('canvas'), antialias: true })
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(product.bg)
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  pmrem.dispose()
  const sky = new THREE.HemisphereLight(0xffffff, 0xd5dae9, 0.95),
    key = new THREE.DirectionalLight(0xfff6ea, 1.85)
  key.position.set(3, 4, 5)
  scene.add(sky, key)
  const meshes = product.meshes.map(({ p, n }) => {
    const geometry = new THREE.BufferGeometry()
    for (const [k, x] of [
      ['position', p],
      ['normal', n],
    ])
      geometry.setAttribute(k, new THREE.BufferAttribute(new Float32Array(decode(x).buffer), 3))
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    )
    scene.add(mesh)
    return mesh
  })
  const box = new THREE.Box3().setFromObject(scene),
    middle = box.getCenter(new THREE.Vector3()),
    radius = box.getSize(new THREE.Vector3()).length() * 0.5 || 1
  const view = product.camera,
    dir = new THREE.Vector3(...view.position).sub(new THREE.Vector3(...view.target)).normalize()
  const camera = new THREE.PerspectiveCamera(30, 1, radius / 1000, radius * 150)
  camera.up.set(...product.up)
  camera.position.copy(middle).addScaledVector(dir, radius * 5)
  const orbit = new OrbitControls(camera, renderer.domElement)
  orbit.enableDamping = true
  orbit.enablePan = false
  orbit.target.copy(middle)
  orbit.minDistance = radius * 0.25
  orbit.maxDistance = radius * 65
  orbit.autoRotateSpeed = 1.6
  let drawRequested = false
  function schedule() {
    if (!drawRequested) {
      drawRequested = true
      requestAnimationFrame(() => {
        drawRequested = false
        orbit.update()
        renderer.render(scene, camera)
        if (orbit.autoRotate) schedule()
      })
    }
  }
  orbit.addEventListener('change', schedule)
  function reset() {
    camera.position.copy(middle).addScaledVector(dir, (radius * 5.8) / Math.min(camera.aspect, 1))
    orbit.update()
    schedule()
  }
  function resize() {
    renderer.setSize(innerWidth, innerHeight, false)
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
    reset()
  }
  function colors(i) {
    product.variants[i].finishes.forEach(({ color, roughness, metalness, glass }, j) => {
      const m = meshes[j]
      const a = m.geometry.getAttribute('color')
      if (a) {
        a.array.set(decode(color))
        a.needsUpdate = true
      } else m.geometry.setAttribute('color', new THREE.BufferAttribute(decode(color), 3, true))
      Object.assign(m.material, { roughness, metalness, transparent: glass, opacity: glass ? 0.48 : 1 })
      m.material.needsUpdate = true
    })
    ;[...$('variants').children].forEach((b, j) => b.classList.toggle('active', i === j))
    schedule()
  }
  product.variants.forEach((v, i) => {
    const b = document.createElement('button')
    b.textContent = v.name
    b.onclick = () => colors(i)
    $('variants').append(b)
  })
  $('reset').onclick = reset
  $('spin').onclick = () => {
    orbit.autoRotate = !orbit.autoRotate
    $('spin').textContent = orbit.autoRotate ? '暂停旋转' : '自动旋转'
    schedule()
  }
  addEventListener('resize', resize)
  colors(0)
  resize()
  $('status').textContent = '拖动旋转 · 滚轮或双指缩放'
}
try {
  init()
} catch (e) {
  $('status').textContent = '此浏览器无法启动三维展示，请使用支持 WebGL 2 的现代浏览器。'
  console.error(e)
}
