import { getSettings, nowKarachiParts } from '../config.js'
import { computeCustomerTotals } from './ledgerService.js'

/**
 * Normalize a Pakistani mobile number into +923XXXXXXXXX format.
 * Throws an Error with a safe message if invalid.
 */
export function formatPakistaniWhatsAppNumber(rawPhone) {
  const digits = String(rawPhone || '').replace(/[^\d]/g, '')
  if (!digits) throw new Error('Phone number is required.')

  let normalized = digits
  if (normalized.startsWith('0092')) {
    normalized = normalized.slice(2)
  }
  if (normalized.startsWith('0') && normalized.length === 11) {
    normalized = `92${normalized.slice(1)}`
  } else if (normalized.startsWith('3') && normalized.length === 10) {
    normalized = `92${normalized}`
  }

  if (!/^923\d{9}$/.test(normalized)) {
    throw new Error('Invalid Pakistani mobile number. Expected format: 03XXXXXXXXX or +923XXXXXXXXX.')
  }
  return `+${normalized}`
}

export function buildTransactionWhatsAppMessage(tx, customer, currentBalance) {
  const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
  const custName = customer?.full_name || 'Customer'
  if (tx.tx_type === 'payment') {
    return (
      `AL JANNAT STORE\n` +
      `Assalam-o-Alaikum ${custName}!\n\n` +
      `Aap ki Rs. ${fmt(tx.amount)} payment receive ho gayi hai.\n\n` +
      `Remaining Balance: Rs. ${fmt(currentBalance)}\n\n` +
      `Shukriya!`
    )
  }
  return (
    `AL JANNAT STORE\n` +
    `Assalam-o-Alaikum ${custName}!\n\n` +
    `Aap ke account mein Rs. ${fmt(tx.amount)} ka udhaar add kiya gaya hai.\n\n` +
    `Current Balance: Rs. ${fmt(currentBalance)}\n\n` +
    `Shukriya!\n` +
    `AL JANNAT STORE`
  )
}

/**
 * Send a WhatsApp chat message via UltraMsg API using Node.js native fetch + URLSearchParams.
 * Never logs or returns API credentials.
 */
export async function sendWhatsAppMessage(phone, message) {
  const settings = getSettings()
  if (!settings.ULTRAMSG_ENABLED) {
    return { ok: false, status: 'disabled', error: 'WhatsApp notifications are disabled (ULTRAMSG_ENABLED=false).' }
  }
  if (!settings.ULTRAMSG_INSTANCE_ID || !settings.ULTRAMSG_TOKEN) {
    return { ok: false, status: 'not_configured', error: 'UltraMsg credentials are not configured.' }
  }

  let formattedPhone
  try {
    formattedPhone = formatPakistaniWhatsAppNumber(phone)
  } catch (err) {
    return { ok: false, status: 'invalid_phone', error: err.message }
  }

  const bodyText = String(message || '').trim()
  if (!bodyText) {
    return { ok: false, status: 'invalid_message', error: 'Message body cannot be empty.' }
  }

  const instanceId = encodeURIComponent(settings.ULTRAMSG_INSTANCE_ID)
  const url = `https://api.ultramsg.com/${instanceId}/messages/chat`
  const params = new URLSearchParams({
    token: settings.ULTRAMSG_TOKEN,
    to: formattedPhone,
    body: bodyText,
  })

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(10000),
    })

    const rawText = await resp.text()
    let parsed = {}
    try {
      parsed = JSON.parse(rawText || '{}')
    } catch {
      parsed = {}
    }

    if (!resp.ok) {
      return {
        ok: false,
        status: 'failed',
        to: formattedPhone,
        error: `UltraMsg HTTP ${resp.status}: ${String(parsed?.error || rawText || 'Request failed').slice(0, 160)}`,
      }
    }

    if (parsed?.error) {
      return {
        ok: false,
        status: 'failed',
        to: formattedPhone,
        error: `UltraMsg error: ${String(parsed.error).slice(0, 160)}`,
      }
    }

    if (parsed?.sent === 'false' || parsed?.sent === false) {
      return {
        ok: false,
        status: 'failed',
        to: formattedPhone,
        error: `UltraMsg rejected message: ${String(parsed?.message || 'sent=false').slice(0, 160)}`,
      }
    }

    return {
      ok: true,
      status: 'submitted',
      to: formattedPhone,
      provider_message_id: parsed?.id ? String(parsed.id) : null,
    }
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError'
    return {
      ok: false,
      status: 'failed',
      to: formattedPhone,
      error: isTimeout ? 'UltraMsg request timed out (10s).' : 'UltraMsg network request failed.',
    }
  }
}

/**
 * Verify UltraMsg instance connectivity without exposing API tokens.
 */
export async function testWhatsAppConnection() {
  const settings = getSettings()
  if (!settings.ULTRAMSG_ENABLED) {
    return { status: 'not_configured', configured: false, detail: 'WhatsApp is disabled.' }
  }
  if (!settings.ULTRAMSG_INSTANCE_ID || !settings.ULTRAMSG_TOKEN) {
    return { status: 'not_configured', configured: false, detail: 'ULTRAMSG_INSTANCE_ID / ULTRAMSG_TOKEN not set.' }
  }

  const instanceId = encodeURIComponent(settings.ULTRAMSG_INSTANCE_ID)
  const qs = new URLSearchParams({ token: settings.ULTRAMSG_TOKEN })
  const url = `https://api.ultramsg.com/${instanceId}/instance/status?${qs.toString()}`

  try {
    const resp = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(8000),
    })
    const rawText = await resp.text()
    let parsed = {}
    try {
      parsed = JSON.parse(rawText || '{}')
    } catch {
      parsed = {}
    }

    if (!resp.ok || parsed?.error) {
      return {
        status: 'connection_error',
        configured: true,
        detail: `UltraMsg HTTP ${resp.status}${parsed?.error ? `: ${String(parsed.error).slice(0, 120)}` : ''}`,
      }
    }

    const accountStatus = String(
      parsed?.status?.accountStatus?.status || parsed?.status?.status || 'authenticated',
    )
    const isError = ['disconnected', 'qr', 'unpaired'].includes(accountStatus.toLowerCase())
    return {
      status: isError ? 'connection_error' : 'connected',
      configured: true,
      detail: `Instance status: ${accountStatus}`,
    }
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError'
    return {
      status: 'connection_error',
      configured: true,
      detail: isTimeout ? 'Connection timed out.' : 'Unable to reach UltraMsg API.',
    }
  }
}

/**
 * Send automatic WhatsApp receipt ONLY after a confirmed credit/payment transaction commits.
 * Deduplicates via message_logs.dedup_key ('tx-{id}') and never throws.
 */
export async function triggerTransactionWhatsApp(db, tx) {
  if (!tx || tx.confirmation_status !== 'confirmed' || !['credit', 'payment'].includes(tx.tx_type)) {
    return { status: 'skipped', reason: 'unconfirmed_or_non_receipt_type' }
  }

  const dedupKey = `tx-${tx.id}`
  const existing = await db.query(
    `SELECT * FROM message_logs WHERE dedup_key = $1 AND status IN ('queued', 'submitted', 'delivered', 'read') LIMIT 1`,
    [dedupKey],
  )
  if (existing.rows[0]) {
    return {
      status: 'duplicate_prevented',
      provider_message_id: existing.rows[0].provider_message_id || null,
    }
  }

  const custRes = await db.query(`SELECT * FROM customers WHERE id = $1`, [tx.customer_id])
  const customer = custRes.rows[0]
  if (!customer) return { status: 'skipped', reason: 'customer_not_found' }
  if (!customer.whatsapp_consent || !customer.reminder_enabled) {
    return { status: 'skipped', reason: 'no_consent_or_disabled' }
  }

  const totals = await computeCustomerTotals(db, customer.id)
  const msgBody = buildTransactionWhatsAppMessage(tx, customer, totals.current_balance)
  const targetPhone = customer.whatsapp_number || customer.phone_number
  const res = await sendWhatsAppMessage(targetPhone, msgBody)

  const { timestamp } = nowKarachiParts()
  const logStatus = res.ok ? 'submitted' : res.status === 'not_configured' || res.status === 'disabled' ? 'skipped' : 'failed'

  if (logStatus !== 'skipped') {
    await db.query(
      `INSERT INTO message_logs
        (customer_id, transaction_id, channel, message_type, recipient_phone, message_body, provider_message_id, status, error_message, retry_count, dedup_key, created_at, updated_at)
       VALUES ($1, $2, 'ultramsg', $3, $4, $5, $6, $7, $8, 0, $9, $10, $10)`,
      [
        customer.id,
        tx.id,
        tx.tx_type === 'payment' ? 'payment_confirmation' : 'new_credit',
        res.to || targetPhone,
        msgBody,
        res.provider_message_id || null,
        logStatus,
        res.error || null,
        dedupKey,
        timestamp,
      ],
    )
  }

  return {
    status: logStatus,
    provider_message_id: res.provider_message_id || null,
    error_message: res.error || null,
  }
}

export async function sendCustomerBalanceWhatsApp(db, customerId, customText = '') {
  const custRes = await db.query(`SELECT * FROM customers WHERE id = $1`, [customerId])
  const customer = custRes.rows[0]
  if (!customer) return { ok: false, status: 'not_found', error: 'Customer not found.' }
  if (!customer.whatsapp_consent) {
    return { ok: false, status: 'no_consent', error: 'Customer has not opted in to WhatsApp notifications.' }
  }

  const totals = await computeCustomerTotals(db, customer.id)
  const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
  const msgBody =
    String(customText || '').trim() ||
    `AL JANNAT STORE\nAssalam-o-Alaikum ${customer.full_name}!\n\nAap ka current outstanding balance Rs. ${fmt(totals.current_balance)} hai.\n\nShukriya!\nAL JANNAT STORE`

  const res = await sendWhatsAppMessage(customer.whatsapp_number || customer.phone_number, msgBody)
  const { timestamp } = nowKarachiParts()
  if (res.ok || res.status === 'failed') {
    await db.query(
      `INSERT INTO message_logs
        (customer_id, transaction_id, channel, message_type, recipient_phone, message_body, provider_message_id, status, error_message, retry_count, dedup_key, created_at, updated_at)
       VALUES ($1, NULL, 'ultramsg', 'manual_reminder', $2, $3, $4, $5, $6, 0, NULL, $7, $7)`,
      [
        customer.id,
        res.to || customer.phone_number,
        msgBody,
        res.provider_message_id || null,
        res.ok ? 'submitted' : 'failed',
        res.error || null,
        timestamp,
      ],
    )
  }
  return res
}
