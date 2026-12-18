import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * 生成服务经常返回图片外链而不是 base64，而图床大多不带 CORS 头，
 * 浏览器无法把成片画进 canvas 合成。这里给 dev / preview 加一个同源代理：
 * GET /__rf_img?url=<encoded> → 服务端抓图回传。
 * 只允许公网 http(s)、只回 image/*，拒绝私网地址，避免变成内网探测跳板。
 */
const IMG_PROXY_PATH = '/__rf_img'
const PRIVATE_HOST =
  /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/i
const MAX_IMAGE_BYTES = 30 * 1024 * 1024

function imageFetchProxy(): Plugin {
  const handler = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith(IMG_PROXY_PATH)) return next()
    const fail = (code: number, msg: string) => {
      res.statusCode = code
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end(msg)
    }
    const parsed = new URL(req.url, 'http://localhost')
    let remote: URL
    try {
      remote = new URL(parsed.searchParams.get('url') || '')
    } catch {
      return fail(400, 'invalid url')
    }
    if (!/^https?:$/.test(remote.protocol) || PRIVATE_HOST.test(remote.hostname))
      return fail(403, 'blocked host')
    try {
      const upstream = await fetch(remote, {
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
        headers: {
          Accept: 'image/*,*/*;q=0.8',
          'User-Agent': 'RenderForge image proxy',
          // 仅当请求方声明的鉴权域名与目标 host 完全一致时才透传 Bearer（网关同域图片需鉴权的场景）
          ...(typeof req.headers['x-rf-auth-host'] === 'string' &&
          req.headers['x-rf-auth-host'] === remote.hostname &&
          typeof req.headers['x-rf-auth'] === 'string'
            ? { Authorization: req.headers['x-rf-auth'] }
            : {}),
        },
      })
      if (!upstream.ok) return fail(502, `upstream ${upstream.status}`)
      const type = upstream.headers.get('content-type') || ''
      if (!type.startsWith('image/')) return fail(415, `not an image: ${type}`)
      const buf = Buffer.from(await upstream.arrayBuffer())
      if (buf.length > MAX_IMAGE_BYTES) return fail(413, 'image too large')
      res.statusCode = 200
      res.setHeader('Content-Type', type)
      res.setHeader('Cache-Control', 'private, max-age=600')
      res.setHeader('Content-Length', String(buf.length))
      res.end(buf)
    } catch {
      return fail(502, 'fetch failed')
    }
  }
  return {
    name: 'renderforge-image-proxy',
    configureServer(server) {
      server.middlewares.use(handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler)
    },
  }
}

export default defineConfig({
  plugins: [react(), imageFetchProxy()],
  server: {
    port: 5180,
    host: '127.0.0.1',
    fs: { allow: ['..'] },
  },
  // libcascade resolves its Emscripten glue relative to its own module URL.
  // Prebundling it under .vite/deps breaks that URL on the first dev import.
  optimizeDeps: { exclude: ['libcascade'] },
  assetsInclude: ['**/*.wasm'],
})
