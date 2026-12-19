import { getSettings } from '../config.js'
import { parseJsonBody } from '../http/body.js'
import { HttpError } from '../http/router.js'
import { sendCustomerBalanceWhatsApp, testWhatsAppConnection } from '../services/whatsappService.js'

export function registerWhatsappRoutes(router, db) {
  router.get('/api/whatsapp/status', async () => {
    const s = getSettings()
    return {
      status: 200,
      body: {
        enabled: s.ULTRAMSG_ENABLED,
        configured: s.ultramsg_configured,
        status: s.ultramsg_configured ? 'connected' : 'not_configured',
      },
    }
  })

  router.post('/api/whatsapp/test-connection', async () => {
    const result = await testWhatsAppConnection()
    return { status: 200, body: result }
  })

  router.post('/api/whatsapp/send-customer/:customer_id', async (req, ctx) => {
    const cid = Number(ctx.params.customer_id)
    if (!Number.isInteger(cid) || cid <= 0) throw new HttpError(422, 'Invalid customer_id.')
    const body = await parseJsonBody(req)
    const res = await sendCustomerBalanceWhatsApp(db, cid, body?.message || '')
    if (!res.ok) {
      const code = res.status === 'not_found' ? 404 : res.status === 'no_consent' ? 400 : 502
      throw new HttpError(code, res.error || 'Failed to send WhatsApp message.')
    }
    return { status: 200, body: res }
  })
}
