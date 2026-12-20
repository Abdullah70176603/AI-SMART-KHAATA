import http from 'node:http'
import { getSettings } from './config.js'
import { getOpenAiQuotaState } from './services/aiService.js'
import { applyCors, HttpError, PureRouter, sendJson } from './http/router.js'
import { registerAiRoutes } from './routes/ai.js'
import { registerCustomerRoutes } from './routes/customers.js'
import { registerDashboardRoutes } from './routes/dashboard.js'
import { registerMlRoutes } from './routes/ml.js'
import { registerTransactionRoutes } from './routes/transactions.js'
import { registerWhatsappRoutes } from './routes/whatsapp.js'

export function createRequestHandler(db) {
  const router = new PureRouter()

  router.get('/', async () => ({
    status: 200,
    body: {
      status: 'ok',
      service: 'AL JANNAT STORE — Pure Node.js API',
      health: '/api/health',
    },
  }))

  router.get('/api/health', async () => {
    const s = getSettings()
    const quota = getOpenAiQuotaState()
    return {
      status: 200,
      body: {
        status: 'ok',
        brand: 'AL JANNAT STORE',
        timezone: s.APP_TIMEZONE,
        currency: 'PKR (Rs.)',
        database_configured: Boolean(s.DATABASE_URL),
        openai_configured: s.openai_configured,
        openai_quota_exhausted: quota.exhausted,
        groq_configured: s.groq_configured,
        ultramsg_configured: s.ultramsg_configured,
        stt_provider: s.stt_provider,
        stt_status: s.groq_configured
          ? 'groq_active'
          : !s.openai_configured
            ? 'key_missing'
            : quota.exhausted
              ? 'quota_exhausted'
              : 'openai_active',
      },
    }
  })

  registerDashboardRoutes(router, db)
  registerCustomerRoutes(router, db)
  registerTransactionRoutes(router, db)
  registerWhatsappRoutes(router, db)
  registerAiRoutes(router, db)
  registerMlRoutes(router, db)

  return async (req, res) => {
    const settings = getSettings()
    applyCors(req, res, settings.cors_origin_list)

    if ((req.method || '').toUpperCase() === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    try {
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
      const matched = router.match(req.method || 'GET', parsedUrl.pathname)
      if (!matched) {
        sendJson(res, 404, { detail: 'Not Found' })
        return
      }
      const result = await matched.handler(req, {
        params: matched.params,
        query: parsedUrl.searchParams,
      })
      sendJson(res, result?.status ?? 200, result?.body ?? null)
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { detail: err.detail })
      } else {
        const safeMsg = String(err?.message || err || 'Internal error').replace(
          /postgres(?:ql)?(?:\+psycopg\d?)?:\/\/\S+/gi,
          'postgresql://[REDACTED]',
        )
        console.error('[Server Error]', safeMsg)
        sendJson(res, 500, { detail: 'Internal Server Error' })
      }
    }
  }
}

export function createAppServer(db) {
  return http.createServer(createRequestHandler(db))
}
