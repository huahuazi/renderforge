import { createInstance } from 'libcascade/single/init'
import wasmUrl from 'libcascade/single/wasm?url'
import { readCad } from './readCad'
import type { ImportResult } from './parseCad'

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    const [oc, bytes] = await Promise.all([createInstance({ locateFile: () => wasmUrl }), file.arrayBuffer()])
    const model = readCad(oc, new Uint8Array(bytes), file.name)
    const buffers: ArrayBuffer[] = []
    for (const geometry of model.geometryByPart.values()) {
      for (const array of Object.values(geometry)) buffers.push(array.buffer)
    }
    self.postMessage({ model } satisfies ImportResult, { transfer: buffers })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'CAD 内核无法读取该文件，请检查模型或重新导出' } satisfies ImportResult)
  }
}
