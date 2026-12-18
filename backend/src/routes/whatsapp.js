import { getSettings, nowKarachiParts, toIsoLocal } from '../config.js'
import { parseJsonBody, readRawBody } from '../http/body.js'
import { HttpError } from '../http/router.js'
import { calculateTotalsFromRows } from '../services/ledgerService.js'
import {
  getInstanceStatus,
  getOrCreateSettings,
  processUltramsgWebhook,
  retryFailedMessages,
  sendBulkReminders,
  sendCustomerReminder,
  verifyWebhookSecret,
} from '../services/ultramsgService.js'

export function registerWhatsappRoutes(router, db) {
  router.get('/api/whatsapp/instance-status', async () => {
    return { status: 200, body: await getInstanceStatus() }
  })

  router.get('/api/whatsapp/dashboard', async () => {
    const setting = await getOrCreateSettings(db)
    const [logsRes, custRes, txRes, totalRes, subRes, delRes, failRes, lastRes] = await Promise.all([
      db.query(
        `SELECT m.*, c.full_name AS customer_name
         FROM message_logs m
         LEFT JOIN customers c ON c.id = m.customer_id
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT 100`,
      ),
      db.query(`SELECT * FROM customers ORDER BY id ASC`),
      db.query(
        `SELECT id, customer_id, tx_type, amount, reference_tx_id
         FROM transactions
         WHERE confirmation_status = 'confirmed'`,
      ),
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs`),
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs WHERE status = 'submitted'`),
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs WHERE status IN ('delivered', 'read')`),
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs WHERE status = 'failed'`),
      db.query(`SELECT created_at FROM message_logs ORDER BY created_at DESC LIMIT 1`),
    ])

    const allTxs = txRes.rows
    const txById = new Map(allTxs.map((t) => [Number(t.id), t]))
    const txsByCust = new Map()
    for (const t of allTxs) {
      const cid = Number(t.customer_id)
      if (!txsByCust.has(cid)) txsByCust.set(cid, [])
      txsByCust.get(cid).push(t)
    }

    const outstandingCustomers = []
    let pendingReminders = 0
    for (const c of custRes.rows) {
      const totals = calculateTotalsFromRows(txsByCust.get(Number(c.id)) || [], txById)
      const bal = totals.current_balance
      if (bal > 0) {
        outstandingCustomers.push({
          id: Number(c.id),
          full_name: c.full_name,
          whatsapp_number: c.whatsapp_number,
          current_balance: bal,
          whatsapp_consent: Boolean(c.whatsapp_consent),
          reminder_enabled: Boolean(c.reminder_enabled),
        })
        if (c.whatsapp_consent && c.reminder_enabled) pendingReminders++
      }
    }

    return {
      status: 200,
      body: {
        configured: getSettings().ultramsg_configured,
        provider: 'UltraMsg (Primary)',
        stats: {
          total_messages: Number(totalRes.rows[0].cnt),
          submitted_messages: Number(subRes.rows[0].cnt),
          delivered_messages: Number(delRes.rows[0].cnt),
          failed_messages: Number(failRes.rows[0].cnt),
          pending_reminders: pendingReminders,
          customers_with_outstanding: outstandingCustomers.length,
          last_message_date: lastRes.rows[0] ? toIsoLocal(lastRes.rows[0].created_at) : null,
        },
        settings: {
          pause_all_automated: Boolean(setting.pause_all_automated),
          monthly_reminder_enabled: Boolean(setting.monthly_reminder_enabled),
          monthly_reminder_day: Number(setting.monthly_reminder_day),
          daily_reminder_enabled: Boolean(setting.daily_reminder_enabled),
          rate_limit_seconds: Number(setting.rate_limit_seconds),
        },
        outstanding_customers: outstandingCustomers,
        logs: logsRes.rows.map((l) => ({
          id: Number(l.id),
          customer_id: Number(l.customer_id),
          customer_name: l.customer_name || `Customer #${l.customer_id}`,
          message_type: l.message_type,
          recipient_phone: l.recipient_phone,
          message_body: l.message_body,
          provider_message_id: l.provider_message_id,
          status: l.status,
          error_message: l.error_message,
          retry_count: Number(l.retry_count),
          created_at: toIsoLocal(l.created_at),
        })),
      },
    }
  })

  router.patch('/api/whatsapp/settings', async (req) => {
    const body = await parseJsonBody(req)
    const setting = await getOrCreateSettings(db)
    const nextPause =
      body.pause_all_automated !== undefined
        ? Boolean(body.pause_all_automated)
        : Boolean(setting.pause_all_automated)
    const nextMonthly =
      body.monthly_reminder_enabled !== undefined
        ? Boolean(body.monthly_reminder_enabled)
        : Boolean(setting.monthly_reminder_enabled)
    const nextDaily =
      body.daily_reminder_enabled !== undefined
        ? Boolean(body.daily_reminder_enabled)
        : Boolean(setting.daily_reminder_enabled)
    const nextRate =
      body.rate_limit_seconds !== undefined && body.rate_limit_seconds !== null
        ? Math.max(0.5, Math.min(Number(body.rate_limit_seconds), 10.0))
        : Number(setting.rate_limit_seconds)

    const upd = await db.query(
      `UPDATE notification_settings
       SET pause_all_automated = $1, monthly_reminder_enabled = $2, daily_reminder_enabled = $3, rate_limit_seconds = $4, updated_at = $5
       WHERE id = 1
       RETURNING *`,
      [nextPause, nextMonthly, nextDaily, nextRate, nowKarachiParts().timestamp],
    )
    const s = upd.rows[0]
    return {
      status: 200,
      body: {
        pause_all_automated: Boolean(s.pause_all_automated),
        monthly_reminder_enabled: Boolean(s.monthly_reminder_enabled),
        daily_reminder_enabled: Boolean(s.daily_reminder_enabled),
        rate_limit_seconds: Number(s.rate_limit_seconds),
      },
    }
  })

  router.post('/api/whatsapp/send-reminder', async (req) => {
    const body = await parseJsonBody(req)
    const customerId = Number(body.customer_id)
    if (!Number.isInteger(customerId) || customerId <= 0) {
      throw new HttpError(422, 'Valid customer_id is required.')
    }
    const log = await sendCustomerReminder(
      db,
      customerId,
      body.message_type || 'manual_reminder',
      false,
    )
    return {
      status: 200,
      body: {
        id: Number(log.id),
        status: log.status,
        error_message: log.error_message,
        provider_message_id: log.provider_message_id,
      },
    }
  })

  router.post('/api/whatsapp/send-all-reminders', async () => {
    return { status: 200, body: await sendBulkReminders(db, 'manual_reminder', false) }
  })

  router.post('/api/whatsapp/retry-failed', async (_req, ctx) => {
    const logIdParam = ctx.query.get('log_id')
    const logId = logIdParam ? Number(logIdParam) : null
    return { status: 200, body: await retryFailedMessages(db, logId) }
  })

  router.post('/api/whatsapp/pause-all', async () => {
    await getOrCreateSettings(db)
    await db.query(
      `UPDATE notification_settings SET pause_all_automated = TRUE, updated_at = $1 WHERE id = 1`,
      [nowKarachiParts().timestamp],
    )
    return { status: 200, body: { pause_all_automated: true } }
  })

  router.post('/api/whatsapp/resume-all', async () => {
    await getOrCreateSettings(db)
    await db.query(
      `UPDATE notification_settings SET pause_all_automated = FALSE, updated_at = $1 WHERE id = 1`,
      [nowKarachiParts().timestamp],
    )
    return { status: 200, body: { pause_all_automated: false } }
  })

  router.post('/api/whatsapp/webhook', async (req, ctx) => {
    const rawBody = await readRawBody(req)
    const secret = req.headers['x-webhook-secret'] || ctx.query.get('secret') || null
    const sig = req.headers['x-ultramsg-signature'] || null

    if (!verifyWebhookSecret(secret, rawBody, sig)) {
      throw new HttpError(403, 'Invalid UltraMsg webhook secret.')
    }
    let payload = {}
    try {
      payload = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {}
    } catch {
      throw new HttpError(400, 'Invalid JSON webhook payload.')
    }
    const updated = await processUltramsgWebhook(db, payload)
    return {
      status: 200,
      body: {
        received: true,
        updated_log_id: updated ? Number(updated.id) : null,
        status: updated ? updated.status : null,
      },
    }
  })

  // Vercel Cron trigger for monthly (1st of month) and optional daily reminders
  router.get('/api/cron/reminders', async (req) => {
    const settings = getSettings()
    if (settings.CRON_SECRET) {
      const auth = String(req.headers.authorization || '')
      if (auth !== `Bearer ${settings.CRON_SECRET}`) {
        throw new HttpError(401, 'Unauthorized cron invocation.')
      }
    }

    const setting = await getOrCreateSettings(db)
    if (setting.pause_all_automated) {
      return { status: 200, body: { paused: true, monthly: null, daily: null } }
    }

    const now = nowKarachiParts()
    let monthly = null
    let daily = null

    if (
      setting.monthly_reminder_enabled &&
      now.dayOfMonth === Number(setting.monthly_reminder_day || 1)
    ) {
      monthly = await sendBulkReminders(db, 'monthly_reminder', true)
    }
    if (setting.daily_reminder_enabled) {
      daily = await sendBulkReminders(db, 'daily_reminder', true)
    }

    return {
      status: 200,
      body: {
        paused: false,
        date_karachi: now.dateStr,
        monthly,
        daily,
      },
    }
  })
}
