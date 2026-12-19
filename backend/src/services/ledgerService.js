import { nowKarachiParts, toDateString, toIsoLocal } from '../config.js'
import { HttpError } from '../http/router.js'
import {
  validateCustomerCreate,
  validateCustomerUpdate,
  validateReversalCreate,
  validateTransactionCreate,
} from '../validators.js'

/** Convert rupees to integer paisa (cents) for exact deterministic financial math. */
function toPaisa(val) {
  const num = Number(val || 0)
  return Math.round(num * 100)
}

function fromPaisa(paisa) {
  return Number((paisa / 100).toFixed(2))
}

export function normalizePakistaniPhone(rawPhone) {
  const cleaned = String(rawPhone || '').trim().replace(/[^\d+]/g, '')
  if (!cleaned) throw new HttpError(400, 'Phone number is required.')
  let c = cleaned
  if (c.startsWith('00')) c = '+' + c.slice(2)
  if (c.startsWith('03') && c.length === 11) return '+92' + c.slice(1)
  if (c.startsWith('3') && c.length === 10) return '+92' + c
  if (c.startsWith('923') && c.length === 12) return '+' + c
  if (c.startsWith('+923') && c.length === 13) return c
  throw new HttpError(
    400,
    `Invalid Pakistani mobile number "${rawPhone}". Use 03XXXXXXXXX, 923XXXXXXXXX, or +923XXXXXXXXX.`,
  )
}

export async function logAudit(db, entityType, entityId, action, details = {}, actor = 'shopkeeper') {
  const { timestamp } = nowKarachiParts()
  await db.query(
    `INSERT INTO audit_logs (entity_type, entity_id, action, actor, details_json, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [entityType, entityId ?? null, action, actor, JSON.stringify(details), timestamp],
  )
}

export function calculateTotalsFromRows(txs, txByIdFallback = null) {
  const txById = txByIdFallback || new Map(txs.map((t) => [Number(t.id), t]))

  let totalCreditPaisa = 0
  let totalPaymentsPaisa = 0
  let totalAdjustmentsPaisa = 0

  for (const tx of txs) {
    const amtPaisa = toPaisa(tx.amount)
    if (tx.tx_type === 'credit') {
      totalCreditPaisa += amtPaisa
    } else if (tx.tx_type === 'payment') {
      totalPaymentsPaisa += amtPaisa
    } else if (tx.tx_type === 'adjustment') {
      totalAdjustmentsPaisa += amtPaisa
    } else if (tx.tx_type === 'reversal' && tx.reference_tx_id) {
      const ref = txById.get(Number(tx.reference_tx_id))
      if (ref) {
        if (ref.tx_type === 'credit') totalCreditPaisa -= amtPaisa
        else if (ref.tx_type === 'payment') totalPaymentsPaisa -= amtPaisa
        else if (ref.tx_type === 'adjustment') totalAdjustmentsPaisa -= toPaisa(ref.amount)
      }
    }
  }

  const outstandingPaisa = totalCreditPaisa - totalPaymentsPaisa + totalAdjustmentsPaisa
  return {
    total_credit: fromPaisa(totalCreditPaisa),
    total_payments: fromPaisa(totalPaymentsPaisa),
    total_adjustments: fromPaisa(totalAdjustmentsPaisa),
    current_balance: fromPaisa(outstandingPaisa),
  }
}

export async function computeCustomerTotals(db, customerId) {
  const { rows: txs } = await db.query(
    `SELECT id, tx_type, amount, reference_tx_id
     FROM transactions
     WHERE customer_id = $1 AND confirmation_status = 'confirmed'`,
    [customerId],
  )
  const txById = new Map(txs.map((t) => [Number(t.id), t]))
  for (const tx of txs) {
    if (tx.tx_type === 'reversal' && tx.reference_tx_id && !txById.has(Number(tx.reference_tx_id))) {
      const refRes = await db.query(
        `SELECT id, tx_type, amount FROM transactions WHERE id = $1`,
        [tx.reference_tx_id],
      )
      if (refRes.rows[0]) txById.set(Number(tx.reference_tx_id), refRes.rows[0])
    }
  }
  return calculateTotalsFromRows(txs, txById)
}

export function serializeCustomerFromTotals(customer, totals) {
  const limitVal = Number(customer.credit_limit)
  const balVal = totals.current_balance
  const utilization = limitVal > 0 ? (balVal / limitVal) * 100 : 0
  return {
    id: Number(customer.id),
    full_name: customer.full_name,
    phone_number: customer.phone_number,
    whatsapp_number: customer.whatsapp_number,
    address: customer.address ?? null,
    credit_limit: limitVal,
    current_balance: balVal,
    total_credit: totals.total_credit,
    total_payments: totals.total_payments,
    total_adjustments: totals.total_adjustments,
    utilization_pct: Number(utilization.toFixed(1)),
    near_limit: utilization >= 80 && balVal > 0,
    over_limit: balVal > limitVal,
    whatsapp_consent: Boolean(customer.whatsapp_consent),
    reminder_enabled: Boolean(customer.reminder_enabled),
    is_demo: Boolean(customer.is_demo),
    created_at: toIsoLocal(customer.created_at),
  }
}

export async function serializeCustomer(db, customer) {
  const totals = await computeCustomerTotals(db, customer.id)
  return serializeCustomerFromTotals(customer, totals)
}

export function serializeTransactionFromMap(tx, reversedByMap = null, customerNameFallback = null) {
  const customerName = tx.customer_name || customerNameFallback || `Customer #${tx.customer_id}`
  return {
    id: Number(tx.id),
    customer_id: Number(tx.customer_id),
    customer_name: customerName,
    tx_type: tx.tx_type,
    amount: Number(tx.amount),
    description: tx.description,
    tx_date: toDateString(tx.tx_date),
    tx_time: tx.tx_time,
    created_at: toIsoLocal(tx.created_at),
    entry_source: tx.entry_source,
    confirmation_status: tx.confirmation_status,
    reference_tx_id: tx.reference_tx_id ? Number(tx.reference_tx_id) : null,
    is_demo: Boolean(tx.is_demo),
    reversed_by_tx_id: reversedByMap ? reversedByMap.get(Number(tx.id)) ?? null : null,
  }
}

export async function serializeTransaction(db, tx) {
  const revRes = await db.query(
    `SELECT id FROM transactions
     WHERE reference_tx_id = $1 AND tx_type = 'reversal' AND confirmation_status = 'confirmed'
     LIMIT 1`,
    [tx.id],
  )
  let customerName = tx.customer_name
  if (!customerName) {
    const cRes = await db.query(`SELECT full_name FROM customers WHERE id = $1`, [tx.customer_id])
    customerName = cRes.rows[0]?.full_name || `Customer #${tx.customer_id}`
  }
  const revMap = revRes.rows[0] ? new Map([[Number(tx.id), Number(revRes.rows[0].id)]]) : null
  return serializeTransactionFromMap(tx, revMap, customerName)
}

export async function createCustomer(db, rawBody) {
  const payload = validateCustomerCreate(rawBody)
  const normPhone = normalizePakistaniPhone(payload.phone_number)
  const normWa = normalizePakistaniPhone(payload.whatsapp_number || payload.phone_number)

  return db.withTransaction(async (txDb) => {
    const existing = await txDb.query(
      `SELECT id, full_name FROM customers WHERE phone_number = $1 LIMIT 1`,
      [normPhone],
    )
    if (existing.rows.length > 0) {
      throw new HttpError(
        409,
        `A customer with phone ${normPhone} already exists (${existing.rows[0].full_name}).`,
      )
    }

    const { timestamp } = nowKarachiParts()
    const ins = await txDb.query(
      `INSERT INTO customers
        (full_name, phone_number, whatsapp_number, address, credit_limit, whatsapp_consent, reminder_enabled, is_demo, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
       RETURNING *`,
      [
        payload.full_name,
        normPhone,
        normWa,
        payload.address,
        payload.credit_limit,
        payload.whatsapp_consent,
        payload.reminder_enabled,
        payload.is_demo,
        timestamp,
      ],
    )
    const customer = ins.rows[0]
    await logAudit(txDb, 'customer', customer.id, 'customer_created', {
      full_name: customer.full_name,
      credit_limit: String(customer.credit_limit),
    })
    return customer
  })
}

export async function updateCustomer(db, customerId, rawBody) {
  const payload = validateCustomerUpdate(rawBody)
  return db.withTransaction(async (txDb) => {
    const existingRes = await txDb.query(`SELECT * FROM customers WHERE id = $1`, [customerId])
    const customer = existingRes.rows[0]
    if (!customer) throw new HttpError(404, 'Customer not found.')

    if (payload.phone_number !== undefined) {
      payload.phone_number = normalizePakistaniPhone(payload.phone_number)
      const conflict = await txDb.query(
        `SELECT id FROM customers WHERE phone_number = $1 AND id <> $2 LIMIT 1`,
        [payload.phone_number, customerId],
      )
      if (conflict.rows.length > 0) {
        throw new HttpError(409, 'Phone number already assigned to another customer.')
      }
    }
    if (payload.whatsapp_number !== undefined && payload.whatsapp_number !== null) {
      payload.whatsapp_number = normalizePakistaniPhone(payload.whatsapp_number)
    }

    const changes = {}
    const sets = []
    const vals = []
    let idx = 1
    for (const [key, value] of Object.entries(payload)) {
      if (String(customer[key]) !== String(value)) {
        changes[key] = { old: String(customer[key]), new: String(value) }
        sets.push(`${key} = $${idx++}`)
        vals.push(value)
      }
    }

    if (sets.length === 0) return customer

    const { timestamp } = nowKarachiParts()
    sets.push(`updated_at = $${idx++}`)
    vals.push(timestamp, customerId)

    const upd = await txDb.query(
      `UPDATE customers SET ${sets.join(', ')} WHERE id = $${idx} RETURNING *`,
      vals,
    )
    await logAudit(txDb, 'customer', customerId, 'customer_updated', changes)
    return upd.rows[0]
  })
}

export async function recordTransaction(db, rawBody) {
  const payload = validateTransactionCreate(rawBody)

  return db.withTransaction(async (txDb) => {
    const custRes = await txDb.query(`SELECT * FROM customers WHERE id = $1`, [payload.customer_id])
    if (!custRes.rows[0]) throw new HttpError(404, 'Customer not found.')

    if (payload.idempotency_key) {
      const idemRes = await txDb.query(
        `SELECT * FROM transactions WHERE idempotency_key = $1 LIMIT 1`,
        [payload.idempotency_key],
      )
      if (idemRes.rows[0]) return { tx: idemRes.rows[0], sendWhatsapp: false }
    }

    const now = nowKarachiParts()
    const txDate = payload.tx_date || now.dateStr
    const txTime = payload.tx_time || now.timeStr
    const cleanDesc = payload.description.trim()

    if (!payload.allow_duplicate && payload.confirmation_status === 'confirmed') {
      const cutoff = new Date(now.timestamp.getTime() - 15000)
      const dupRes = await txDb.query(
        `SELECT id FROM transactions
         WHERE customer_id = $1 AND tx_type = $2 AND amount = $3
           AND description = $4 AND confirmation_status = 'confirmed'
           AND created_at >= $5
         LIMIT 1`,
        [payload.customer_id, payload.tx_type, payload.amount, cleanDesc, cutoff],
      )
      if (dupRes.rows.length > 0) {
        throw new HttpError(
          409,
          'Duplicate transaction detected within 15 seconds. Confirm allow_duplicate if intentional.',
        )
      }
    }

    if (payload.tx_type === 'reversal') {
      if (!payload.reference_tx_id) {
        throw new HttpError(400, 'Reversal requires reference_tx_id.')
      }
      const refRes = await txDb.query(`SELECT * FROM transactions WHERE id = $1`, [
        payload.reference_tx_id,
      ])
      const refTx = refRes.rows[0]
      if (!refTx || Number(refTx.customer_id) !== payload.customer_id) {
        throw new HttpError(404, 'Referenced transaction not found for customer.')
      }
      if (refTx.tx_type === 'reversal') {
        throw new HttpError(400, 'Cannot reverse a reversal transaction.')
      }
      if (refTx.confirmation_status !== 'confirmed') {
        throw new HttpError(400, 'Only confirmed transactions can be reversed.')
      }
      const revCheck = await txDb.query(
        `SELECT id FROM transactions
         WHERE reference_tx_id = $1 AND tx_type = 'reversal' AND confirmation_status = 'confirmed'
         LIMIT 1`,
        [refTx.id],
      )
      if (revCheck.rows.length > 0) {
        throw new HttpError(409, 'This transaction has already been reversed.')
      }
    }

    const finalDesc =
      cleanDesc || `${payload.tx_type.charAt(0).toUpperCase() + payload.tx_type.slice(1)} entry`
    const ins = await txDb.query(
      `INSERT INTO transactions
        (customer_id, tx_type, amount, description, tx_date, tx_time, created_at, entry_source, confirmation_status, reference_tx_id, idempotency_key, is_demo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        payload.customer_id,
        payload.tx_type,
        payload.amount,
        finalDesc,
        txDate,
        txTime,
        now.timestamp,
        payload.entry_source,
        payload.confirmation_status,
        payload.reference_tx_id,
        payload.idempotency_key,
        payload.is_demo,
      ],
    )
    const tx = ins.rows[0]

    if (tx.tx_type === 'payment' && tx.confirmation_status === 'confirmed') {
      await txDb.query(
        `INSERT INTO payments (customer_id, transaction_id, amount, payment_method, notes, is_demo, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          tx.customer_id,
          tx.id,
          tx.amount,
          payload.payment_method || 'cash',
          tx.description,
          tx.is_demo,
          now.timestamp,
        ],
      )
    }

    await logAudit(txDb, 'transaction', tx.id, `transaction_${tx.confirmation_status}`, {
      customer_id: tx.customer_id,
      tx_type: tx.tx_type,
      amount: String(tx.amount),
      entry_source: tx.entry_source,
    })

    return { tx, sendWhatsapp: payload.send_whatsapp }
  })
}

export async function confirmPendingTransaction(db, txId, paymentMethod = 'cash') {
  return db.withTransaction(async (txDb) => {
    const res = await txDb.query(`SELECT * FROM transactions WHERE id = $1`, [txId])
    const tx = res.rows[0]
    if (!tx) throw new HttpError(404, 'Transaction not found.')
    if (tx.confirmation_status !== 'pending') {
      throw new HttpError(400, `Transaction is already ${tx.confirmation_status}.`)
    }

    const upd = await txDb.query(
      `UPDATE transactions SET confirmation_status = 'confirmed' WHERE id = $1 RETURNING *`,
      [txId],
    )
    const confirmed = upd.rows[0]

    if (confirmed.tx_type === 'payment') {
      const existingPay = await txDb.query(
        `SELECT id FROM payments WHERE transaction_id = $1 LIMIT 1`,
        [confirmed.id],
      )
      if (existingPay.rows.length === 0) {
        const { timestamp } = nowKarachiParts()
        await txDb.query(
          `INSERT INTO payments (customer_id, transaction_id, amount, payment_method, notes, is_demo, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            confirmed.customer_id,
            confirmed.id,
            confirmed.amount,
            paymentMethod || 'cash',
            confirmed.description,
            confirmed.is_demo,
            timestamp,
          ],
        )
      }
    }

    await logAudit(txDb, 'transaction', confirmed.id, 'transaction_confirmed_by_owner', {
      customer_id: confirmed.customer_id,
      amount: String(confirmed.amount),
      tx_type: confirmed.tx_type,
    })
    return confirmed
  })
}

export async function rejectPendingTransaction(db, txId) {
  return db.withTransaction(async (txDb) => {
    const res = await txDb.query(`SELECT * FROM transactions WHERE id = $1`, [txId])
    const tx = res.rows[0]
    if (!tx) throw new HttpError(404, 'Transaction not found.')
    if (tx.confirmation_status !== 'pending') {
      throw new HttpError(400, `Transaction is already ${tx.confirmation_status}.`)
    }
    const upd = await txDb.query(
      `UPDATE transactions SET confirmation_status = 'rejected' WHERE id = $1 RETURNING *`,
      [txId],
    )
    await logAudit(txDb, 'transaction', tx.id, 'transaction_rejected_by_owner', {
      customer_id: tx.customer_id,
      amount: String(tx.amount),
    })
    return upd.rows[0]
  })
}

export async function reverseTransaction(db, txId, rawBody) {
  const payload = validateReversalCreate(rawBody)
  const refRes = await db.query(`SELECT * FROM transactions WHERE id = $1`, [txId])
  const refTx = refRes.rows[0]
  if (!refTx) throw new HttpError(404, 'Transaction not found.')

  const { tx } = await recordTransaction(db, {
    customer_id: Number(refTx.customer_id),
    tx_type: 'reversal',
    amount: Math.abs(Number(refTx.amount)),
    description: `Reversal of TX #${refTx.id}: ${payload.reason}`,
    entry_source: 'manual',
    confirmation_status: 'confirmed',
    reference_tx_id: Number(refTx.id),
    idempotency_key: payload.idempotency_key,
    is_demo: Boolean(refTx.is_demo),
  })
  return tx
}

export async function deleteCustomer(db, customerId) {
  return db.withTransaction(async (txDb) => {
    const custRes = await txDb.query(`SELECT * FROM customers WHERE id = $1`, [customerId])
    const customer = custRes.rows[0]
    if (!customer) throw new HttpError(404, 'Customer not found.')

    await txDb.query(`UPDATE pending_voice_sessions SET created_customer_id = NULL WHERE created_customer_id = $1`, [customerId])
    await txDb.query(`DELETE FROM message_logs WHERE customer_id = $1`, [customerId])
    const payDel = await txDb.query(`DELETE FROM payments WHERE customer_id = $1`, [customerId])
    await txDb.query(`UPDATE transactions SET reference_tx_id = NULL WHERE customer_id = $1`, [customerId])
    const txDel = await txDb.query(`DELETE FROM transactions WHERE customer_id = $1`, [customerId])
    await txDb.query(`DELETE FROM customers WHERE id = $1`, [customerId])

    await logAudit(txDb, 'customer', customerId, 'customer_deleted', {
      full_name: customer.full_name,
      phone_number: customer.phone_number,
      deleted_transactions: txDel.rowCount || 0,
      deleted_payments: payDel.rowCount || 0,
    })

    return {
      deleted: true,
      customer_id: Number(customerId),
      full_name: customer.full_name,
      deleted_transactions: txDel.rowCount || 0,
    }
  })
}

export async function deleteTransaction(db, txId) {
  return db.withTransaction(async (txDb) => {
    const res = await txDb.query(`SELECT * FROM transactions WHERE id = $1`, [txId])
    const tx = res.rows[0]
    if (!tx) throw new HttpError(404, 'Transaction not found.')

    await txDb.query(`UPDATE transactions SET reference_tx_id = NULL WHERE reference_tx_id = $1`, [txId])
    await txDb.query(`DELETE FROM message_logs WHERE transaction_id = $1`, [txId])
    await txDb.query(`DELETE FROM payments WHERE transaction_id = $1`, [txId])
    await txDb.query(`DELETE FROM transactions WHERE id = $1`, [txId])

    await logAudit(txDb, 'transaction', txId, 'transaction_deleted', {
      customer_id: Number(tx.customer_id),
      tx_type: tx.tx_type,
      amount: String(tx.amount),
      description: tx.description,
    })

    return {
      deleted: true,
      transaction_id: Number(txId),
      customer_id: Number(tx.customer_id),
    }
  })
}

function addDaysIso(isoDate, deltaDays) {
  const d = new Date(`${isoDate}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + deltaDays)
  return d.toISOString().slice(0, 10)
}

function formatShortDay(isoDate) {
  const d = new Date(`${isoDate}T00:00:00Z`)
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })
}

export async function getDashboardMetrics(db) {
  const { dateStr: today } = nowKarachiParts()
  const monthStart = today.slice(0, 8) + '01'

  const [custRes, txRes] = await Promise.all([
    db.query(`SELECT * FROM customers ORDER BY id ASC`),
    db.query(
      `SELECT t.*, c.full_name AS customer_name
       FROM transactions t
       LEFT JOIN customers c ON c.id = t.customer_id
       WHERE t.confirmation_status = 'confirmed'
       ORDER BY t.tx_date DESC, t.id DESC`,
    ),
  ])

  const confirmedTxs = txRes.rows
  const txById = new Map(confirmedTxs.map((t) => [Number(t.id), t]))
  const txsByCust = new Map()
  const reversedByMap = new Map()
  for (const t of confirmedTxs) {
    const cid = Number(t.customer_id)
    if (!txsByCust.has(cid)) txsByCust.set(cid, [])
    txsByCust.get(cid).push(t)
    if (t.tx_type === 'reversal' && t.reference_tx_id) {
      reversedByMap.set(Number(t.reference_tx_id), Number(t.id))
    }
  }

  const customerOuts = custRes.rows.map((c) => {
    const totals = calculateTotalsFromRows(txsByCust.get(Number(c.id)) || [], txById)
    return serializeCustomerFromTotals(c, totals)
  })

  function effectiveCreditPayment(txList) {
    let cPaisa = 0
    let pPaisa = 0
    for (const t of txList) {
      const amtPaisa = toPaisa(t.amount)
      if (t.tx_type === 'credit') cPaisa += amtPaisa
      else if (t.tx_type === 'payment') pPaisa += amtPaisa
      else if (t.tx_type === 'reversal' && t.reference_tx_id) {
        const ref = txById.get(Number(t.reference_tx_id))
        if (ref) {
          if (ref.tx_type === 'credit') cPaisa -= amtPaisa
          else if (ref.tx_type === 'payment') pPaisa -= amtPaisa
        }
      }
    }
    return { credit: fromPaisa(cPaisa), payments: fromPaisa(pPaisa) }
  }

  const todayTxs = confirmedTxs.filter((t) => toDateString(t.tx_date) === today)
  const monthTxs = confirmedTxs.filter((t) => toDateString(t.tx_date) >= monthStart)
  const todayStats = effectiveCreditPayment(todayTxs)
  const monthStats = effectiveCreditPayment(monthTxs)

  const totalOutstanding = Number(
    customerOuts.reduce((acc, c) => acc + c.current_balance, 0).toFixed(2),
  )
  const nearLimit = customerOuts.filter((c) => c.near_limit || c.over_limit)
  const overLimit = customerOuts.filter((c) => c.over_limit)
  const topOutstanding = customerOuts
    .filter((c) => c.current_balance > 0)
    .sort((a, b) => b.current_balance - a.current_balance)
    .slice(0, 5)

  const dailyChart = []
  for (let offset = 6; offset >= 0; offset--) {
    const iso = addDaysIso(today, -offset)
    const dayTxs = confirmedTxs.filter((t) => toDateString(t.tx_date) === iso)
    const dp = effectiveCreditPayment(dayTxs)
    dailyChart.push({
      date: formatShortDay(iso),
      iso_date: iso,
      credit: dp.credit,
      payments: dp.payments,
    })
  }

  const recentSerialized = confirmedTxs
    .slice(0, 12)
    .map((t) => serializeTransactionFromMap(t, reversedByMap))

  return {
    total_customers: customerOuts.length,
    total_outstanding_credit: totalOutstanding,
    today_credit: todayStats.credit,
    today_payments: todayStats.payments,
    monthly_credit: monthStats.credit,
    monthly_payments: monthStats.payments,
    customers_near_limit_count: nearLimit.length,
    customers_over_limit_count: overLimit.length,
    recent_transactions: recentSerialized,
    top_outstanding_customers: topOutstanding,
    customers_near_limit: nearLimit,
    daily_chart: dailyChart,
    has_demo_data: customerOuts.some((c) => c.is_demo),
  }
}

/**
 * Ensure notification_settings row 1 exists, and seed 5 demo customers ONLY if customers table is completely empty.
 * Never touches or overwrites existing PostgreSQL records.
 */
export async function seedInitialData(db) {
  await db.query(
    `INSERT INTO notification_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  )
  const cntRes = await db.query(`SELECT COUNT(*) AS cnt FROM customers`)
  if (Number(cntRes.rows[0].cnt) > 0) return

  const { dateStr: today, timestamp: nowTs } = nowKarachiParts()
  const demoCustomers = [
    {
      full_name: 'Shahmeer',
      phone_number: '+923036584161',
      address: 'House 14, Gulberg III, Lahore',
      credit_limit: 30000,
      whatsapp_consent: true,
      txs: [
        ['credit', 500, 'Demo: Cooking oil & atta', -9],
        ['credit', 1000, 'Demo: Tea, sugar & rice', -5],
        ['credit', 1580, 'Demo: Monthly grocery items', -2],
        ['payment', 1000, 'Demo: Cash partial payment', -1],
      ],
    },
    {
      full_name: 'Aqib',
      phone_number: '+923447425015',
      address: 'Street 4, Model Town, Lahore',
      credit_limit: 13000,
      whatsapp_consent: true,
      txs: [
        ['credit', 4500, 'Demo: Bulk flour & pulses', -10],
        ['credit', 3200, 'Demo: Dairy & beverages', -4],
        ['payment', 2000, 'Demo: EasyPaisa payment', -2],
      ],
    },
    {
      full_name: 'Ammar',
      phone_number: '+923092450891',
      address: 'Block B, Johar Town, Lahore',
      credit_limit: 10000,
      whatsapp_consent: true,
      txs: [
        ['credit', 8900, 'Demo: Family ration pack', -6],
        ['credit', 4100, 'Demo: Spices & dry fruits', -1],
        ['payment', 1500, 'Demo: Cash payment', 0],
      ],
    },
    {
      full_name: 'Hassan',
      phone_number: '+923234192872',
      address: 'Main Bazar, Township, Lahore',
      credit_limit: 33000,
      whatsapp_consent: false,
      txs: [
        ['credit', 2400, 'Demo: Snacks & cold drinks', -7],
        ['payment', 2400, 'Demo: Full cash settlement', -3],
      ],
    },
    {
      full_name: 'Saleh',
      phone_number: '+923204464446',
      address: 'Sector C, Bahria Town, Lahore',
      credit_limit: 18000,
      whatsapp_consent: true,
      txs: [
        ['credit', 6500, 'Demo: Household essentials', -8],
        ['credit', 3800, 'Demo: Bakery & frozen items', 0],
        ['payment', 1000, 'Demo: Partial cash payment', 0],
      ],
    },
  ]

  await db.withTransaction(async (txDb) => {
    for (const item of demoCustomers) {
      const custRes = await txDb.query(
        `INSERT INTO customers
          (full_name, phone_number, whatsapp_number, address, credit_limit, whatsapp_consent, reminder_enabled, is_demo, created_at, updated_at)
         VALUES ($1, $2, $2, $3, $4, $5, TRUE, TRUE, $6, $6)
         RETURNING id`,
        [item.full_name, item.phone_number, item.address, item.credit_limit, item.whatsapp_consent, nowTs],
      )
      const custId = custRes.rows[0].id
      for (let idx = 0; idx < item.txs.length; idx++) {
        const [txType, amount, descText, offset] = item.txs[idx]
        const txDate = addDaysIso(today, offset)
        const txTime = `${String(10 + idx).padStart(2, '0')}:15:00`
        const createdAt = new Date(`${txDate}T${txTime}Z`)
        const txIns = await txDb.query(
          `INSERT INTO transactions
            (customer_id, tx_type, amount, description, tx_date, tx_time, created_at, entry_source, confirmation_status, is_demo)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'manual', 'confirmed', TRUE)
           RETURNING id`,
          [custId, txType, amount, descText, txDate, txTime, createdAt],
        )
        if (txType === 'payment') {
          await txDb.query(
            `INSERT INTO payments (customer_id, transaction_id, amount, payment_method, notes, is_demo, created_at)
             VALUES ($1, $2, $3, 'cash', $4, TRUE, $5)`,
            [custId, txIns.rows[0].id, amount, descText, createdAt],
          )
        }
      }
    }
    await logAudit(txDb, 'system', null, 'seeded_demo_data', { demo_customers: 5 }, 'system')
  })
}
