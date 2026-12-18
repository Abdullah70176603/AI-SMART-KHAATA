import { createRequestHandler } from '../backend/src/app.js'
import { createDbAdapter } from '../backend/src/db.js'

let _cachedHandler = globalThis.__aljannatVercelHandler || null

export function createVercelHandler(dbOverride = null) {
  const db = dbOverride || createDbAdapter()
  const requestHandler = createRequestHandler(db)

  return async function vercelApiHandler(req, res) {
    // Normalize URL path in case Vercel catch-all routing omits '/api' or appends internal route params
    const parsed = new URL(req.url || '/api/health', `http://${req.headers.host || 'localhost'}`)
    if (!parsed.pathname.startsWith('/api') && parsed.pathname !== '/') {
      parsed.pathname = `/api${parsed.pathname.startsWith('/') ? '' : '/'}${parsed.pathname}`
    }
    if (parsed.pathname === '/api' || parsed.pathname === '/api/') {
      parsed.pathname = '/api/health'
    }
    req.url = `${parsed.pathname}${parsed.search}`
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
