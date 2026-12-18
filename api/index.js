import { createRequestHandler } from '../backend/src/app.js'
import { createDbAdapter } from '../backend/src/db.js'

let _cachedHandler = globalThis.__aljannatVercelHandler || null

export function createVercelHandler(dbOverride = null) {
  const db = dbOverride || createDbAdapter()
  const requestHandler = createRequestHandler(db)

  return async function vercelApiHandler(req, res) {
    const parsed = new URL(req.url || '/api/health', `http://${req.headers.host || 'localhost'}`)
    const rewrittenPath = parsed.searchParams.get('__path')

    if (rewrittenPath !== null) {
      parsed.searchParams.delete('__path')
      const cleanSegs = rewrittenPath.replace(/^\/+/, '')
      parsed.pathname = cleanSegs ? `/api/${cleanSegs}` : '/api/health'
    } else if (!parsed.pathname.startsWith('/api') && parsed.pathname !== '/') {
      parsed.pathname = `/api${parsed.pathname.startsWith('/') ? '' : '/'}${parsed.pathname}`
    }

    if (parsed.pathname === '/api' || parsed.pathname === '/api/' || parsed.pathname === '/api/index.js') {
      parsed.pathname = '/api/health'
    }

    const qs = parsed.searchParams.toString()
    req.url = qs ? `${parsed.pathname}?${qs}` : parsed.pathname
    return requestHandler(req, res)
  }
}

export default async function handler(req, res) {
  if (!_cachedHandler) {
    _cachedHandler = createVercelHandler()
    globalThis.__aljannatVercelHandler = _cachedHandler
  }
  return _cachedHandler(req, res)
}
