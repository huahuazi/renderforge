import type { ModelData } from '../types'

export interface Topology {
  /** One xyz triple per native B-rep vertex (not tessellation nodes). */
  vertices: Float32Array
  /** Polylines sampled on native edges. Offsets count xyz triples, not floats. */
  edgePoints: Float32Array
  edgeOffsets: Uint32Array
}
export interface PartGeometryData extends Topology {
  position: Float32Array
  normal: Float32Array
  /** Per triangle, part-local face ID. Faces are contiguous within a part. */
  triangleFace: Int32Array
}
export interface ParsedModel {
  data: ModelData
  geometryByPart: Map<string, PartGeometryData>
}
export type ImportResult = { model: ParsedModel } | { error: string }

/** One isolated OCCT heap per import; transfer buffers, then reclaim the WASM heap. */
export async function parseCadFile(file: File, signal?: AbortSignal): Promise<ParsedModel> {
  if (!/\.(step|stp|iges|igs|brep)$/i.test(file.name)) throw new Error('请选择 STEP、IGES 或 BREP 文件')
  if (file.size > 100 * 1024 * 1024) throw new Error('文件超过 100 MB，请分部件导出后再导入')
  if (!file.size) throw new Error('文件为空')
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./cad.worker.ts', import.meta.url), { type: 'module' })
  let abort: (() => void) | undefined
  try {
    return await new Promise<ParsedModel>((resolve, reject) => {
      abort = () => reject(new DOMException('导入已取消', 'AbortError'))
      signal?.addEventListener('abort', abort, { once: true })
      worker.onerror = e => reject(new Error(`CAD 解析器出错：${e.message || '无法加载本地内核'}`))
      worker.onmessageerror = () => reject(new Error('几何数据传输失败'))
      worker.onmessage = ({ data }: MessageEvent<ImportResult>) => 'error' in data ? reject(new Error(data.error)) : resolve(data.model)
      worker.postMessage(file)
    })
  } finally {
    if (abort) signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
}
