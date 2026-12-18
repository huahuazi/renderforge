import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { downloadBlob } from './exportPack'
import { uid, type Project } from './studio'

// Files and images live in IndexedDB, never localStorage. A single transaction commits
// a revision and its lightweight recent-project pointer, including on project switches.
let connection: Promise<IDBDatabase> | undefined
function db() {
  return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('renderforge-studio', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('items')
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  }))
}
export async function read<T>(key: string) {
  const d = await db()
  return new Promise<T | undefined>((resolve, reject) => {
    const r = d.transaction('items').objectStore('items').get(key)
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
export async function write(entries: Record<string, unknown>) {
  const d = await db()
  return new Promise<void>((resolve, reject) => {
    const t = d.transaction('items', 'readwrite')
    t.oncomplete = () => resolve()
    t.onabort = () => reject(t.error)
    const store = t.objectStore('items')
    for (const [k, v] of Object.entries(entries))
      if (v === null) store.delete(k)
      else store.put(v, k)
  })
}
export type Recent = { name: string; id: string; time: number }
export async function recent() {
  const d = await db()
  return new Promise<Recent[]>((resolve, reject) => {
    const r = d
      .transaction('items')
      .objectStore('items')
      .getAll(IDBKeyRange.bound('recent:', 'recent:\uffff'))
    r.onsuccess = () => resolve(r.result.sort((a, b) => b.time - a.time))
    r.onerror = () => reject(r.error)
  })
}
export function saveProject(p: Project) {
  const time = Date.now()
  return write({
    ['doc:' + p.id]: { ...p, time },
    ['recent:' + p.id]: { id: p.id, name: p.name, time },
    last: p.id,
  })
}
export function forget(id: string) {
  return write({ ['doc:' + id]: null, ['recent:' + id]: null })
}
export async function identify(file: File) {
  if (file.size > 100 * 1024 * 1024) throw Error('单个 CAD 文件不得超过 100 MB')
  if (!crypto.subtle) return uid()
  const b = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, '0')).join('')
}
export const safe = (s: string) =>
  s
    .replace(/[\u0000-\u001f\\/:*?"<>|\s]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 130) || 'RenderForge'
const maxProjectBytes = 512 * 1024 * 1024
export async function exportProject(p: Project) {
  const data: Record<string, Uint8Array> = {
    'project.json': strToU8(JSON.stringify({ ...p, schema: 'rf/2', files: p.files.map((f) => f.name) })),
  }
  const total = p.files.reduce((size, file) => size + file.size, data['project.json'].byteLength)
  if (total > maxProjectBytes) throw Error('项目展开后超过 512 MB，请先备份成片，再精简历史记录或模型。')
  for (const [i, f] of p.files.entries()) data['model-' + i] = new Uint8Array(await f.arrayBuffer())
  downloadBlob(new Blob([zipSync(data, { level: 1 })], { type: 'application/zip' }), safe(p.name) + '.rfpack')
}
export async function importProject(file: File) {
  let size = 0
  const data = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (f) => {
      if ((size += f.originalSize) > maxProjectBytes) throw Error('项目解压超过 512 MB')
      return /^(project\.json|model-\d+)$/.test(f.name)
    },
  })
  if (!data['project.json']) throw Error('缺少项目描述文件')
  const parsed = JSON.parse(strFromU8(data['project.json']), (k, v) => {
    if (
      ['texture', 'hdr', 'backdrop', 'url', 'before', 'mask', 'hitMap'].includes(k) &&
      v &&
      !/^data:(image\/(png|webp|jpeg)|application\/octet-stream);base64,/.test(v)
    )
      throw Error('仅支持内嵌的本地图片与 HDR')
    return v
  })
  if (
    parsed.schema !== 'rf/2' ||
    !parsed.files?.length ||
    !parsed.frame?.paint ||
    !Array.isArray(parsed.results)
  )
    throw Error('无法识别该项目版本')
  const files = parsed.files.map((name: string, i: number) => {
    if (!data['model-' + i]) throw Error('项目缺少模型')
    return new File([data['model-' + i]], name)
  })
  if (
    !Array.isArray(parsed.groups) ||
    !Array.isArray(parsed.shots) ||
    !Array.isArray(parsed.variants) ||
    !Array.isArray(parsed.versions) ||
    !parsed.frame.light ||
    !parsed.frame.paint.surfaces ||
    !parsed.frame.paint.details ||
    !Array.isArray(parsed.frame.hidden) ||
    !Array.isArray(parsed.frame.positions) ||
    !parsed.frame.front ||
    !parsed.frame.up ||
    !parsed.ai ||
    !parsed.output ||
    !['1:1', '4:5', '3:4', '16:9', '9:16'].includes(parsed.output.ratio) ||
    ![1024, 1536, 2048, 3072, 4096].includes(parsed.output.size)
  )
    throw Error('项目数据不完整，无法恢复工作台')
  const current = JSON.stringify(parsed.frame.paint)
  for (const v of parsed.variants)
    if (JSON.stringify(v.paint) === current) {
      parsed.frame.paint = v.paint
      break
    }
  return { ...parsed, id: uid(), files } as Project
}
