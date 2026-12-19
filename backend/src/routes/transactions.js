import { parseJsonBody } from '../http/body.js'
import { HttpError } from '../http/router.js'
import {
  computeCustomerTotals,
  confirmPendingTransaction,
  deleteTransaction,
  recordTransaction,
  rejectPendingTransaction,
  reverseTransaction,
  serializeTransaction,
  serializeTransactionFromMap,
} from '../services/ledgerService.js'
import { triggerTransactionWhatsApp } from '../services/whatsappService.js'

export function registerTransactionRoutes(router, db) {
  router.get('/api/transactions', async (_req, ctx) => {
    const customerId = ctx.query.get('customer_id')
    const txType = ctx.query.get('tx_type')
    const confStatus = ctx.query.get('confirmation_status')
    const limit = Math.max(1, Math.min(500, Number(ctx.query.get('limit') || 100)))

    const where = []
    const params = []
    let idx = 1
    if (customerId !== null && customerId !== '') {
      where.push(`t.customer_id = $${idx++}`)
      params.push(Number(customerId))
    }
    if (txType) {
      where.push(`t.tx_type = $${idx++}`)
      params.push(txType)
    }
    if (confStatus) {
      where.push(`t.confirmation_status = $${idx++}`)
      params.push(confStatus)
    }
    params.push(limit)

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const [txRes, revRes] = await Promise.all([
      db.query(
        `SELECT t.*, c.full_name AS customer_name
         FROM transactions t
         LEFT JOIN customers c ON c.id = t.customer_id
         ${whereSql}
         ORDER BY t.tx_date DESC, t.id DESC
         LIMIT $${idx}`,
        params,
      ),
      db.query(
        `SELECT id, reference_tx_id
         FROM transactions
         WHERE tx_type = 'reversal' AND confirmation_status = 'confirmed'`,
      ),
    ])

    const reversedByMap = new Map()
    for (const r of revRes.rows) {
      if (r.reference_tx_id) reversedByMap.set(Number(r.reference_tx_id), Number(r.id))
    }

    return {
      status: 200,
      body: txRes.rows.map((t) => serializeTransactionFromMap(t, reversedByMap)),
    }
  })

  router.post('/api/transactions', async (req) => {
    const body = await parseJsonBody(req)
    const { tx, sendWhatsapp } = await recordTransaction(db, body)
    let waResult = null
    if (
      sendWhatsapp &&
      tx.confirmation_status === 'confirmed' &&
      ['credit', 'payment'].includes(tx.tx_type)
    ) {
      try {
        waResult = await triggerTransactionWhatsApp(db, tx)
      } catch (err) {
        waResult = { status: 'failed', error_message: String(err?.message || err).slice(0, 160) }
      }
    }
    const [out, totals] = await Promise.all([
      serializeTransaction(db, tx),
      computeCustomerTotals(db, tx.customer_id),
    ])
    out.updated_balance = totals.current_balance
    if (waResult) {
      out.whatsapp_status = waResult.status
      if (waResult.error_message) out.whatsapp_error = waResult.error_message
    }
    return { status: 201, body: out }
  })

  router.post('/api/transactions/:tx_id/confirm', async (_req, ctx) => {
    const txId = Number(ctx.params.tx_id)
    if (!Number.isInteger(txId) || txId <= 0) throw new HttpError(422, 'Invalid tx_id.')
    const paymentMethod = ctx.query.get('payment_method') || 'cash'
    const sendWhatsapp = ctx.query.get('send_whatsapp') !== 'false'

    const tx = await confirmPendingTransaction(db, txId, paymentMethod)
    let waResult = null
    if (sendWhatsapp && ['credit', 'payment'].includes(tx.tx_type)) {
      try {
        waResult = await triggerTransactionWhatsApp(db, tx)
      } catch (err) {
        waResult = { status: 'failed', error_message: String(err?.message || err).slice(0, 160) }
      }
    }
    const [out, totals] = await Promise.all([
      serializeTransaction(db, tx),
      computeCustomerTotals(db, tx.customer_id),
    ])
    out.updated_balance = totals.current_balance
    if (waResult) {
      out.whatsapp_status = waResult.status
      if (waResult.error_message) out.whatsapp_error = waResult.error_message
    }
    return { status: 200, body: out }
  })

  router.post('/api/transactions/:tx_id/reject', async (_req, ctx) => {
    const txId = Number(ctx.params.tx_id)
    if (!Number.isInteger(txId) || txId <= 0) throw new HttpError(422, 'Invalid tx_id.')
    const tx = await rejectPendingTransaction(db, txId)
    return { status: 200, body: await serializeTransaction(db, tx) }
  })

  router.post('/api/transactions/:tx_id/reverse', async (req, ctx) => {
    const txId = Number(ctx.params.tx_id)
    if (!Number.isInteger(txId) || txId <= 0) throw new HttpError(422, 'Invalid tx_id.')
    const body = await parseJsonBody(req)
    const tx = await reverseTransaction(db, txId, body)
    return { status: 201, body: await serializeTransaction(db, tx) }
  })

  router.delete('/api/transactions/:tx_id', async (_req, ctx) => {
    const txId = Number(ctx.params.tx_id)
    if (!Number.isInteger(txId) || txId <= 0) throw new HttpError(422, 'Invalid tx_id.')
    return { status: 200, body: await deleteTransaction(db, txId) }
  })
}
