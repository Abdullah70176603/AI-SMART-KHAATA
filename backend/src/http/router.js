export class HttpError extends Error {
  constructor(status, detail) {
    super(typeof detail === 'string' ? detail : JSON.stringify(detail))
    this.status = status
    this.detail = detail
  }
}

export function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

export function applyCors(req, res, allowedOrigins) {
  const origin = req.headers.origin
  const reqHost = req.headers['x-forwarded-host'] || req.headers.host || ''
  const isSameHost =
    Boolean(origin && reqHost) &&
    (origin === `https://${reqHost}` || origin === `http://${reqHost}`)

  if (
    origin &&
    (isSameHost || allowedOrigins.includes('*') || allowedOrigins.includes(origin))
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Credentials', 'true')
  } else if (!origin && allowedOrigins.length > 0) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigins[0])
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization',
  )
}

export class PureRouter {
  constructor() {
    this.routes = []
  }

  add(method, pattern, handler) {
    const segments = pattern.split('/').filter(Boolean)
    this.routes.push({ method: method.toUpperCase(), pattern, segments, handler })
  }

  get(pattern, handler) {
    this.add('GET', pattern, handler)
  }

  post(pattern, handler) {
    this.add('POST', pattern, handler)
  }

  patch(pattern, handler) {
    this.add('PATCH', pattern, handler)
  }

  delete(pattern, handler) {
    this.add('DELETE', pattern, handler)
  }

  match(method, pathname) {
    const reqSegs = pathname.split('/').filter(Boolean)
    const upperMethod = method.toUpperCase()
    for (const route of this.routes) {
      if (route.method !== upperMethod) continue
      if (route.segments.length !== reqSegs.length) continue
      const params = {}
      let matched = true
      for (let i = 0; i < route.segments.length; i++) {
        const rSeg = route.segments[i]
        const pSeg = reqSegs[i]
        if (rSeg.startsWith(':')) {
          params[rSeg.slice(1)] = decodeURIComponent(pSeg)
        } else if (rSeg !== pSeg) {
          matched = false
          break
        }
      }
      if (matched) return { handler: route.handler, params }
    }
    return null
  }
}
