import { HttpError } from './http/router.js'

const TX_TYPES = new Set(['credit', 'payment', 'adjustment', 'reversal'])
const ENTRY_SOURCES = new Set(['voice', 'image', 'text', 'manual'])
const CONFIRM_STATUSES = new Set(['pending', 'confirmed', 'rejected'])

function validationError(msg) {
  return new HttpError(422, msg)
}

export function cleanCustomerName(raw) {
  if (typeof raw !== 'string') throw validationError('Customer name is required.')
  const cleaned = raw.trim().split(/\s+/).filter(Boolean).join(' ')
  if (!cleaned || cleaned.length > 120) {
    throw validationError('Customer name must be between 1 and 120 characters.')
  }
  return cleaned
}

export function validateCustomerCreate(body) {
  if (!body || typeof body !== 'object') throw validationError('Invalid customer payload.')
  const full_name = cleanCustomerName(body.full_name)
  if (typeof body.phone_number !== 'string' || body.phone_number.trim().length < 7) {
    throw validationError('Phone number must be at least 7 characters.')
  }
  const phone_number = body.phone_number.trim().slice(0, 32)
  const whatsapp_number =
    typeof body.whatsapp_number === 'string' && body.whatsapp_number.trim()
      ? body.whatsapp_number.trim().slice(0, 32)
      : null
  const address =
    typeof body.address === 'string' && body.address.trim()
      ? body.address.trim().slice(0, 255)
      : null

  const creditLimitRaw = body.credit_limit === undefined ? 20000 : Number(body.credit_limit)
  if (!Number.isFinite(creditLimitRaw) || creditLimitRaw <= 0 || creditLimitRaw > 10000000) {
    throw validationError('Credit limit must be greater than 0 and <= 10,000,000.')
  }

  return {
    full_name,
    phone_number,
    whatsapp_number,
    address,
    credit_limit: Number(creditLimitRaw.toFixed(2)),
    whatsapp_consent: Boolean(body.whatsapp_consent ?? false),
    reminder_enabled: body.reminder_enabled === undefined ? true : Boolean(body.reminder_enabled),
    is_demo: Boolean(body.is_demo ?? false),
  }
}

export function validateCustomerUpdate(body) {
  if (!body || typeof body !== 'object') throw validationError('Invalid update payload.')
  const out = {}
  if (body.full_name !== undefined && body.full_name !== null) {
    out.full_name = cleanCustomerName(body.full_name)
  }
  if (body.phone_number !== undefined && body.phone_number !== null) {
    if (typeof body.phone_number !== 'string' || body.phone_number.trim().length < 7) {
      throw validationError('Phone number must be at least 7 characters.')
    }
    out.phone_number = body.phone_number.trim().slice(0, 32)
  }
  if (body.whatsapp_number !== undefined) {
    out.whatsapp_number =
      typeof body.whatsapp_number === 'string' && body.whatsapp_number.trim()
        ? body.whatsapp_number.trim().slice(0, 32)
        : null
  }
  if (body.address !== undefined) {
    out.address =
      typeof body.address === 'string' && body.address.trim()
        ? body.address.trim().slice(0, 255)
        : null
  }
  if (body.credit_limit !== undefined && body.credit_limit !== null) {
    const val = Number(body.credit_limit)
    if (!Number.isFinite(val) || val <= 0 || val > 10000000) {
      throw validationError('Credit limit must be greater than 0 and <= 10,000,000.')
    }
    out.credit_limit = Number(val.toFixed(2))
  }
  if (body.whatsapp_consent !== undefined) {
    out.whatsapp_consent = Boolean(body.whatsapp_consent)
  }
  if (body.reminder_enabled !== undefined) {
    out.reminder_enabled = Boolean(body.reminder_enabled)
  }
  return out
}

export function validateTransactionCreate(body) {
  if (!body || typeof body !== 'object') throw validationError('Invalid transaction payload.')
  const customer_id = Number(body.customer_id)
  if (!Number.isInteger(customer_id) || customer_id <= 0) {
    throw validationError('Valid customer_id is required.')
  }
  const tx_type = String(body.tx_type || '').trim()
  if (!TX_TYPES.has(tx_type)) {
    throw validationError('tx_type must be credit, payment, adjustment, or reversal.')
  }
  const amountNum = Number(body.amount)
  if (!Number.isFinite(amountNum)) {
    throw validationError('Valid financial amount is required.')
  }
  if (['credit', 'payment', 'reversal'].includes(tx_type) && amountNum <= 0) {
    throw validationError('Amount must be greater than zero.')
  }
  if (tx_type === 'adjustment' && amountNum === 0) {
    throw validationError('Adjustment amount cannot be zero.')
  }
  if (Math.abs(amountNum) > 10000000) {
    throw validationError('Amount exceeds maximum allowed limit.')
  }

  const entry_source = String(body.entry_source || 'manual')
  if (!ENTRY_SOURCES.has(entry_source)) {
    throw validationError('Invalid entry_source.')
  }
  const confirmation_status = String(body.confirmation_status || 'confirmed')
  if (!CONFIRM_STATUSES.has(confirmation_status)) {
    throw validationError('Invalid confirmation_status.')
  }

  return {
    customer_id,
    tx_type,
    amount: Number(amountNum.toFixed(2)),
    description: typeof body.description === 'string' ? body.description.slice(0, 500) : '',
    tx_date: body.tx_date ? String(body.tx_date).slice(0, 10) : null,
    tx_time: body.tx_time ? String(body.tx_time).slice(0, 16) : null,
    entry_source,
    confirmation_status,
    reference_tx_id: body.reference_tx_id ? Number(body.reference_tx_id) : null,
    payment_method: typeof body.payment_method === 'string' ? body.payment_method.slice(0, 40) : 'cash',
    idempotency_key: body.idempotency_key ? String(body.idempotency_key).slice(0, 120) : null,
    allow_duplicate: Boolean(body.allow_duplicate ?? false),
    is_demo: Boolean(body.is_demo ?? false),
    send_whatsapp: body.send_whatsapp === undefined ? true : Boolean(body.send_whatsapp),
  }
}

export function validateReversalCreate(body) {
  if (!body || typeof body !== 'object') throw validationError('Invalid reversal payload.')
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (reason.length < 3 || reason.length > 300) {
    throw validationError('Reversal reason must be between 3 and 300 characters.')
  }
  return {
    reason,
    idempotency_key: body.idempotency_key ? String(body.idempotency_key).slice(0, 120) : null,
  }
}

export function validateTextIn(body, fieldName = 'command') {
  if (!body || typeof body !== 'object') throw validationError('Invalid request payload.')
  const text = typeof body[fieldName] === 'string' ? body[fieldName].trim() : ''
  if (text.length < 2 || text.length > 1000) {
    throw validationError(`${fieldName} must be between 2 and 1000 characters.`)
  }
  return text
}
