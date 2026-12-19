import { parseJsonBody } from '../http/body.js'
import { HttpError } from '../http/router.js'
import {
  calculateTotalsFromRows,
  createCustomer,
  deleteCustomer,
  serializeCustomer,
  serializeCustomerFromTotals,
  serializeTransaction,
  updateCustomer,
} from '../services/ledgerService.js'

export function registerCustomerRoutes(router, db) {
  router.get('/api/customers', async (_req, ctx) => {
    const search = (ctx.query.get('search') || '').trim()
    const onlyOutstanding = ctx.query.get('only_outstanding') === 'true'

    const custQuery = search
      ? db.query(
          `SELECT * FROM customers
           WHERE full_name ILIKE $1 OR phone_number ILIKE $1 OR whatsapp_number ILIKE $1
           ORDER BY id ASC`,
          [`%${search}%`],
        )
      : db.query(`SELECT * FROM customers ORDER BY id ASC`)

    const [custRes, txRes] = await Promise.all([
      custQuery,
      db.query(
        `SELECT id, customer_id, tx_type, amount, reference_tx_id
         FROM transactions
         WHERE confirmation_status = 'confirmed'`,
      ),
    ])

    const allTxs = txRes.rows
    const txById = new Map(allTxs.map((t) => [Number(t.id), t]))
    const txsByCust = new Map()
    for (const t of allTxs) {
      const cid = Number(t.customer_id)
      if (!txsByCust.has(cid)) txsByCust.set(cid, [])
      txsByCust.get(cid).push(t)
    }

    const results = custRes.rows.map((c) => {
      const totals = calculateTotalsFromRows(txsByCust.get(Number(c.id)) || [], txById)
      return serializeCustomerFromTotals(c, totals)
    })
    return {
      status: 200,
      body: onlyOutstanding ? results.filter((c) => c.current_balance > 0) : results,
    }
  })

  router.post('/api/customers', async (req) => {
    const body = await parseJsonBody(req)
    const customer = await createCustomer(db, body)
    return { status: 201, body: await serializeCustomer(db, customer) }
  })

  router.get('/api/customers/:customer_id', async (_req, ctx) => {
    const customerId = Number(ctx.params.customer_id)
    if (!Number.isInteger(customerId) || customerId <= 0) {
      throw new HttpError(422, 'Invalid customer_id.')
    }
    const res = await db.query(`SELECT * FROM customers WHERE id = $1`, [customerId])
    if (!res.rows[0]) throw new HttpError(404, 'Customer not found.')
    return { status: 200, body: await serializeCustomer(db, res.rows[0]) }
  })

  router.patch('/api/customers/:customer_id', async (req, ctx) => {
    const customerId = Number(ctx.params.customer_id)
    if (!Number.isInteger(customerId) || customerId <= 0) {
      throw new HttpError(422, 'Invalid customer_id.')
    }
    const body = await parseJsonBody(req)
    const customer = await updateCustomer(db, customerId, body)
    return { status: 200, body: await serializeCustomer(db, customer) }
  })

  router.delete('/api/customers/:customer_id', async (_req, ctx) => {
    const customerId = Number(ctx.params.customer_id)
    if (!Number.isInteger(customerId) || customerId <= 0) {
      throw new HttpError(422, 'Invalid customer_id.')
    }
    return { status: 200, body: await deleteCustomer(db, customerId) }
  })

  router.get('/api/customers/:customer_id/transactions', async (_req, ctx) => {
    const customerId = Number(ctx.params.customer_id)
    if (!Number.isInteger(customerId) || customerId <= 0) {
      throw new HttpError(422, 'Invalid customer_id.')
    }
    const custRes = await db.query(`SELECT id, full_name FROM customers WHERE id = $1`, [customerId])
    if (!custRes.rows[0]) throw new HttpError(404, 'Customer not found.')

    const includePending = ctx.query.get('include_pending') !== 'false'
    const sql = includePending
      ? `SELECT t.*, c.full_name AS customer_name FROM transactions t
         LEFT JOIN customers c ON c.id = t.customer_id
         WHERE t.customer_id = $1 ORDER BY t.tx_date DESC, t.id DESC`
      : `SELECT t.*, c.full_name AS customer_name FROM transactions t
         LEFT JOIN customers c ON c.id = t.customer_id
         WHERE t.customer_id = $1 AND t.confirmation_status = 'confirmed'
         ORDER BY t.tx_date DESC, t.id DESC`
    const { rows } = await db.query(sql, [customerId])
    const out = []
    for (const t of rows) out.push(await serializeTransaction(db, t))
    return { status: 200, body: out }
  })
}
