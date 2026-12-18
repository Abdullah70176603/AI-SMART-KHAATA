import crypto from 'node:crypto'
import { getSettings, nowKarachiParts } from '../config.js'
import { HttpError } from '../http/router.js'
import { computeCustomerTotals, logAudit, normalizePakistaniPhone } from './ledgerService.js'

function fmtRs(val) {
  const num = Number(val || 0)
  return Number.isInteger(num)
    ? num.toLocaleString('en-US')
    : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function firstName(fullName) {
  return String(fullName || 'Customer').trim().split(/\s+/)[0]
}

export function buildMessageText(messageType, customer, balance, txAmount = null) {
  const name = firstName(customer.full_name)
  const balStr = fmtRs(balance)
  const amtStr = txAmount !== null ? fmtRs(txAmount) : '0'

  if (messageType === 'new_credit') {
    return (
      `Assalam-o-Alaikum ${name}!\n\n` +
      `Aap ke AL JANNAT Store account mein Rs. ${amtStr} ka naya udhaar add hua hai.\n\n` +
      `Total outstanding balance: Rs. ${balStr}.\n\n` +
      `Thank you!\nAL JANNAT Store`
    )
  }
  if (messageType === 'final_payment' || (messageType === 'payment_confirmation' && Number(balance) <= 0)) {
    return (
      `Assalam-o-Alaikum ${name}!\n\n` +
      `Aap ki Rs. ${amtStr} payment receive ho gayi hai.\n\n` +
      `Remaining balance: Rs. ${balStr}. Aap ka hisaab clear ho gaya hai!\n\n` +
      `Thank you!\nAL JANNAT Store`
    )
  }
  if (messageType === 'payment_confirmation') {
    return (
      `Assalam-o-Alaikum ${name}!\n\n` +
      `Aap ki Rs. ${amtStr} payment receive ho gayi hai.\n\n` +
      `Remaining balance: Rs. ${balStr}.\n\n` +
      `Thank you!\nAL JANNAT Store`
    )
  }
  return (
    `Assalam-o-Alaikum ${name}!\n\n` +
    `AL JANNAT Store par aap ka outstanding balance Rs. ${balStr} hai.\n\n` +
    `Meherbani farma kar apna udhaar clear kar dein.\n\n` +
    `Thank you!`
  )
}

export function getUltramsgInstanceBaseUrl() {
  const settings = getSettings()
  const base = settings.ULTRAMSG_BASE_URL.trim().replace(/\/+$/, '')
  const inst = settings.ULTRAMSG_INSTANCE_ID.trim().replace(/^\/+|\/+$/g, '')
  if (!inst) return base
  if (base.endsWith(`/${inst}`)) return base
  return `${base}/${inst}`
}

export async function getInstanceStatus() {
  const settings = getSettings()
  if (!settings.ultramsg_configured) {
    return {
      configured: false,
      account_status: 'not_configured',
      detail: 'Set ULTRAMSG_INSTANCE_ID and ULTRAMSG_TOKEN in environment variables.',
    }
  }
  const url = `${getUltramsgInstanceBaseUrl()}/instance/status?token=${encodeURIComponent(
    settings.ULTRAMSG_TOKEN,
  )}`
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(5000) })
    if (!resp.ok) {
      return { configured: true, account_status: 'error', detail: `HTTP ${resp.status}` }
    }
    const data = await resp.json()
    const acct = data?.status?.accountStatus || {}
    return {
      configured: true,
      account_status: acct.status || 'unknown',
      substatus: acct.substatus || '',
    }
  } catch (err) {
    return {
      configured: true,
      account_status: 'unreachable',
      detail: String(err?.message || err).slice(0, 180),
    }
  }
}

export async function getOrCreateSettings(db) {
  const res = await db.query(`SELECT * FROM notification_settings WHERE id = 1`)
  if (res.rows[0]) return res.rows[0]
  const ins = await db.query(
    `INSERT INTO notification_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING RETURNING *`,
  )
  if (ins.rows[0]) return ins.rows[0]
  const after = await db.query(`SELECT * FROM notification_settings WHERE id = 1`)
  return after.rows[0]
}

export async function sendViaUltramsg(
  db,
  {
    customer,
    messageType,
    messageBody,
    transactionId = null,
    dedupKey = null,
    existingLog = null,
  },
) {
  const settings = getSettings()
  const phone = normalizePakistaniPhone(customer.whatsapp_number || customer.phone_number)

  if (dedupKey && !existingLog) {
    const alreadyRes = await db.query(
      `SELECT * FROM message_logs
       WHERE dedup_key = $1 AND status IN ('queued', 'submitted', 'delivered', 'read')
       LIMIT 1`,
      [dedupKey],
    )
    if (alreadyRes.rows[0]) return alreadyRes.rows[0]
  }

  const { timestamp } = nowKarachiParts()
  let log
  if (existingLog) {
    const upd = await db.query(
      `UPDATE message_logs
       SET status = 'queued', error_message = NULL, retry_count = retry_count + 1, updated_at = $1
       WHERE id = $2
       RETURNING *`,
      [timestamp, existingLog.id],
    )
    log = upd.rows[0]
  } else {
    const ins = await db.query(
      `INSERT INTO message_logs
        (customer_id, transaction_id, channel, message_type, recipient_phone, message_body, status, dedup_key, created_at, updated_at)
       VALUES ($1, $2, 'ultramsg', $3, $4, $5, 'queued', $6, $7, $7)
       RETURNING *`,
      [customer.id, transactionId, messageType, phone, messageBody, dedupKey, timestamp],
    )
    log = ins.rows[0]
  }

  if (!settings.ultramsg_configured) {
    const failUpd = await db.query(
      `UPDATE message_logs SET status = 'failed', error_message = $1, updated_at = $2 WHERE id = $3 RETURNING *`,
      [
        'UltraMsg credentials (ULTRAMSG_INSTANCE_ID / ULTRAMSG_TOKEN) are not configured in environment variables.',
        nowKarachiParts().timestamp,
        log.id,
      ],
    )
    return failUpd.rows[0]
  }

  const url = `${getUltramsgInstanceBaseUrl()}/messages/chat`
  const form = new URLSearchParams({
    token: settings.ULTRAMSG_TOKEN,
    to: phone,
    body: messageBody,
  })

  let nextStatus = 'unknown'
  let providerId = null
  let errorMsg = null

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(8000),
    })
    const text = await resp.text()
    if (resp.status >= 400) {
      nextStatus = 'failed'
      errorMsg = `UltraMsg HTTP ${resp.status}: ${text.slice(0, 300)}`
    } else {
      let data = {}
      try {
        data = JSON.parse(text)
      } catch {
        data = {}
      }
      const sentFlag = String(data.sent || '').toLowerCase()
      if (sentFlag === 'true' || data.id) {
        nextStatus = 'submitted'
        providerId = data.id !== undefined && data.id !== null ? String(data.id) : null
      } else if (data.error) {
        nextStatus = 'failed'
        errorMsg = String(data.error).slice(0, 300)
      } else {
        nextStatus = 'unknown'
        errorMsg = `Unrecognized provider response: ${text.slice(0, 200)}`
      }
    }
  } catch (err) {
    nextStatus = 'failed'
    errorMsg =
      err?.name === 'TimeoutError'
        ? 'UltraMsg request timed out after 15s.'
        : `UltraMsg error: ${String(err?.message || err).slice(0, 250)}`
  }

  const finalUpd = await db.query(
    `UPDATE message_logs
     SET status = $1, provider_message_id = COALESCE($2, provider_message_id), error_message = $3, updated_at = $4
     WHERE id = $5
     RETURNING *`,
    [nextStatus, providerId, errorMsg, nowKarachiParts().timestamp, log.id],
  )
  return finalUpd.rows[0]
}

export async function triggerTransactionWhatsapp(db, tx) {
  const cRes = await db.query(`SELECT * FROM customers WHERE id = $1`, [tx.customer_id])
  const customer = cRes.rows[0]
  if (!customer || !customer.whatsapp_consent) return null

  const totals = await computeCustomerTotals(db, customer.id)
  const balance = totals.current_balance
  const amt = Number(tx.amount)

  let msgType = null
  if (tx.tx_type === 'credit') msgType = 'new_credit'
  else if (tx.tx_type === 'payment') {
    msgType = balance <= 0 ? 'final_payment' : 'payment_confirmation'
  }
  if (!msgType) return null

  const body = buildMessageText(msgType, customer, balance, amt)
  return sendViaUltramsg(db, {
    customer,
    messageType: msgType,
    messageBody: body,
    transactionId: tx.id,
    dedupKey: `tx:${tx.id}:${msgType}`,
  })
}

export async function sendCustomerReminder(
  db,
  customerId,
  messageType = 'manual_reminder',
  isAutomated = false,
) {
  const cRes = await db.query(`SELECT * FROM customers WHERE id = $1`, [customerId])
  const customer = cRes.rows[0]
  if (!customer) throw new HttpError(404, 'Customer not found.')
  if (!customer.whatsapp_consent) {
    throw new HttpError(400, `${customer.full_name} has not opted in for WhatsApp notifications.`)
  }
  if (isAutomated && !customer.reminder_enabled) {
    throw new HttpError(400, `Reminders are disabled for ${customer.full_name}.`)
  }

  const totals = await computeCustomerTotals(db, customer.id)
  const balance = totals.current_balance
  if (balance <= 0) {
    throw new HttpError(400, `${customer.full_name} has Rs. 0 outstanding balance.`)
  }

  const now = nowKarachiParts()
  let dedupKey = null
  if (messageType === 'monthly_reminder') dedupKey = `monthly:${customer.id}:${now.yearMonth}`
  else if (messageType === 'daily_reminder') dedupKey = `daily:${customer.id}:${now.dateStr}`

  const body = buildMessageText(messageType, customer, balance)
  const log = await sendViaUltramsg(db, {
    customer,
    messageType,
    messageBody: body,
    dedupKey,
  })
  await logAudit(db, 'message_log', log.id, `whatsapp_${messageType}`, {
    customer_id: customer.id,
    status: log.status,
  })
  return log
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function sendBulkReminders(
  db,
  messageType = 'manual_reminder',
  isAutomated = false,
) {
  const setting = await getOrCreateSettings(db)
  if (isAutomated && setting.pause_all_automated) {
    return { sent: 0, skipped: 0, failed: 0, paused: true, logs: [] }
  }

  const custRes = await db.query(
    `SELECT * FROM customers WHERE whatsapp_consent = TRUE AND reminder_enabled = TRUE ORDER BY id ASC`,
  )
  const delayMs = Math.max(200, Math.min(Number(setting.rate_limit_seconds || 1.5), 5.0) * 1000)

  let sent = 0
  let failed = 0
  let skipped = 0
  const logIds = []

  for (let i = 0; i < custRes.rows.length; i++) {
    const cust = custRes.rows[i]
    const totals = await computeCustomerTotals(db, cust.id)
    if (totals.current_balance <= 0) {
      skipped++
      continue
    }
    if (i > 0) await sleep(delayMs)
    try {
      const log = await sendCustomerReminder(db, cust.id, messageType, isAutomated)
      logIds.push(Number(log.id))
      if (['submitted', 'delivered', 'read'].includes(log.status)) sent++
      else failed++
    } catch {
      skipped++
    }
  }

  return { sent, failed, skipped, paused: false, log_ids: logIds }
}

export async function retryFailedMessages(db, logId = null) {
  const setting = await getOrCreateSettings(db)
  const delayMs = Math.max(200, Math.min(Number(setting.rate_limit_seconds || 1.5), 5.0) * 1000)

  const logsRes =
    logId !== null
      ? await db.query(`SELECT * FROM message_logs WHERE status = 'failed' AND id = $1 ORDER BY id ASC`, [logId])
      : await db.query(`SELECT * FROM message_logs WHERE status = 'failed' ORDER BY id ASC`)

  let retried = 0
  let succeeded = 0
  for (let i = 0; i < logsRes.rows.length; i++) {
    const log = logsRes.rows[i]
    const cRes = await db.query(`SELECT * FROM customers WHERE id = $1`, [log.customer_id])
    const cust = cRes.rows[0]
    if (!cust) continue
    if (i > 0) await sleep(delayMs)
    const updated = await sendViaUltramsg(db, {
      customer: cust,
      messageType: log.message_type,
      messageBody: log.message_body,
      transactionId: log.transaction_id,
      existingLog: log,
    })
    retried++
    if (['submitted', 'delivered', 'read'].includes(updated.status)) succeeded++
  }
  return { retried, succeeded }
}

function timingSafeStrEqual(a, b) {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

export function verifyWebhookSecret(providedSecret, rawBody = Buffer.alloc(0), signature = null) {
  const secret = getSettings().ULTRAMSG_WEBHOOK_SECRET
  if (!secret) return true
  if (providedSecret && timingSafeStrEqual(String(providedSecret).trim(), secret)) return true
  if (signature && rawBody && rawBody.length > 0) {
    const digest = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
    if (timingSafeStrEqual(String(signature).trim(), digest)) return true
  }
  return false
}

export async function processUltramsgWebhook(db, payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  const msgId = String(data?.id || payload?.id || '').trim()
  if (!msgId) return null

  const res = await db.query(
    `SELECT * FROM message_logs WHERE provider_message_id = $1 LIMIT 1`,
    [msgId],
  )
  const log = res.rows[0]
  if (!log) return null

  const eventName = String(payload?.event_name || '').toLowerCase()
  const ack = String(data?.ack ?? '').toLowerCase()
  const statusStr = String(data?.status || '').toLowerCase()

  let nextStatus = log.status
  if (['3', 'read', 'played'].includes(ack) || statusStr.includes('read')) nextStatus = 'read'
  else if (['2', 'device', 'delivered'].includes(ack) || statusStr.includes('delivered')) {
    nextStatus = 'delivered'
  } else if (['1', 'server', 'sent'].includes(ack) || statusStr.includes('sent')) {
    nextStatus = 'submitted'
  } else if (eventName.includes('fail') || statusStr.includes('error') || ack === '-1') {
    nextStatus = 'failed'
  }

  const upd = await db.query(
    `UPDATE message_logs SET status = $1, updated_at = $2 WHERE id = $3 RETURNING *`,
    [nextStatus, nowKarachiParts().timestamp, log.id],
  )
  return upd.rows[0]
}
