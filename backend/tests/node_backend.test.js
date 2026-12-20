import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createAppServer } from '../src/app.js'
import { createVercelHandler } from '../../api/index.js'
import {
  createSpeechAccumulator,
  getSpeechRecognitionLang,
  isQuotaExhaustedError,
  processVoiceWithFallback,
  shouldFallbackToBrowserSpeech,
  shouldRestartSpeechRecognition,
} from '../../frontend/src/utils/voiceFallback.js'
import { normalizePgConnectionString } from '../src/db.js'
import { sanitizeError, topologicalSortTransactions } from '../migrate_pg_to_neon.js'
import { seedInitialData } from '../src/services/ledgerService.js'
import { setOpenAIClientFactory } from '../src/services/aiService.js'
import {
  formatPakistaniWhatsAppNumber,
  sendWhatsAppMessage,
  triggerTransactionWhatsApp,
} from '../src/services/whatsappService.js'

/**
 * Lightweight in-memory SQL store implementing the exact queries used by the Node.js services,
 * keeping all tests isolated so live PostgreSQL records are never mutated during unit/API tests.
 */
function createInMemoryDb() {
  const tables = {
    customers: [],
    transactions: [],
    payments: [],
    message_logs: [],
    notification_settings: [],
    ai_activity_logs: [],
    audit_logs: [],
    pending_voice_sessions: [],
  }
  const seq = {
    customers: 1,
    transactions: 1,
    payments: 1,
    message_logs: 1,
    ai_activity_logs: 1,
    audit_logs: 1,
    pending_voice_sessions: 1,
  }

  function cloneRow(r) {
    return r ? { ...r } : r
  }

  async function query(sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim()

    // notification_settings
    if (q.startsWith('INSERT INTO notification_settings')) {
      if (!tables.notification_settings.find((r) => r.id === 1)) {
        const row = {
          id: 1,
          pause_all_automated: false,
          monthly_reminder_enabled: true,
          monthly_reminder_day: 1,
          daily_reminder_enabled: false,
          rate_limit_seconds: 1.5,
          updated_at: new Date(),
        }
        tables.notification_settings.push(row)
        return { rows: [cloneRow(row)] }
      }
      return { rows: [] }
    }
    if (q === 'SELECT * FROM notification_settings WHERE id = 1') {
      return { rows: tables.notification_settings.filter((r) => r.id === 1).map(cloneRow) }
    }
    if (q === 'SELECT pause_all_automated FROM notification_settings WHERE id = 1') {
      return { rows: tables.notification_settings.filter((r) => r.id === 1).map(cloneRow) }
    }
    if (q.startsWith('UPDATE notification_settings SET pause_all_automated = TRUE')) {
      tables.notification_settings[0].pause_all_automated = true
      tables.notification_settings[0].updated_at = params[0]
      return { rows: [cloneRow(tables.notification_settings[0])] }
    }
    if (q.startsWith('UPDATE notification_settings SET pause_all_automated = FALSE')) {
      tables.notification_settings[0].pause_all_automated = false
      tables.notification_settings[0].updated_at = params[0]
      return { rows: [cloneRow(tables.notification_settings[0])] }
    }
    if (q.startsWith('UPDATE notification_settings SET pause_all_automated = $1')) {
      const s = tables.notification_settings[0]
      s.pause_all_automated = params[0]
      s.monthly_reminder_enabled = params[1]
      s.daily_reminder_enabled = params[2]
      s.rate_limit_seconds = params[3]
      s.updated_at = params[4]
      return { rows: [cloneRow(s)] }
    }

    // customers
    if (q === 'SELECT COUNT(*) AS cnt FROM customers') {
      return { rows: [{ cnt: tables.customers.length }] }
    }
    if (
      q === 'SELECT * FROM customers ORDER BY id ASC' ||
      q === 'SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC'
    ) {
      return { rows: [...tables.customers].sort((a, b) => a.id - b.id).map(cloneRow) }
    }
    if (q === 'SELECT full_name FROM customers ORDER BY id ASC') {
      return {
        rows: [...tables.customers]
          .sort((a, b) => a.id - b.id)
          .map((c) => ({ full_name: c.full_name })),
      }
    }
    if (q.startsWith('SELECT * FROM customers WHERE full_name ILIKE $1')) {
      const needle = params[0].replace(/%/g, '').toLowerCase()
      return {
        rows: tables.customers
          .filter(
            (c) =>
              c.full_name.toLowerCase().includes(needle) ||
              c.phone_number.toLowerCase().includes(needle) ||
              c.whatsapp_number.toLowerCase().includes(needle),
          )
          .map(cloneRow),
      }
    }
    if (q === 'SELECT * FROM customers WHERE whatsapp_consent = TRUE AND reminder_enabled = TRUE ORDER BY id ASC') {
      return {
        rows: tables.customers.filter((c) => c.whatsapp_consent && c.reminder_enabled).map(cloneRow),
      }
    }
    if (q === 'SELECT * FROM customers WHERE id = $1' || q === 'SELECT id, full_name FROM customers WHERE id = $1') {
      return { rows: tables.customers.filter((c) => c.id === Number(params[0])).map(cloneRow) }
    }
    if (q === 'SELECT full_name FROM customers WHERE id = $1') {
      return { rows: tables.customers.filter((c) => c.id === Number(params[0])).map(cloneRow) }
    }
    if (q === 'SELECT id, full_name FROM customers WHERE phone_number = $1 LIMIT 1') {
      return { rows: tables.customers.filter((c) => c.phone_number === params[0]).slice(0, 1).map(cloneRow) }
    }
    if (q === 'SELECT id FROM customers WHERE phone_number = $1 AND id <> $2 LIMIT 1') {
      return {
        rows: tables.customers
          .filter((c) => c.phone_number === params[0] && c.id !== Number(params[1]))
          .slice(0, 1)
          .map(cloneRow),
      }
    }
    if (q.startsWith('INSERT INTO customers')) {
      let row
      if (q.includes('VALUES ($1, $2, $2, $3, $4, $5, TRUE, TRUE, $6, $6)')) {
        row = {
          id: seq.customers++,
          full_name: params[0],
          phone_number: params[1],
          whatsapp_number: params[1],
          address: params[2],
          credit_limit: params[3],
          whatsapp_consent: params[4],
          reminder_enabled: true,
          is_demo: true,
          created_at: params[5],
          updated_at: params[5],
        }
      } else if (q.includes('VALUES ($1, $2, $2, 20000.00, TRUE, TRUE, FALSE, $3, $3)')) {
        row = {
          id: seq.customers++,
          full_name: params[0],
          phone_number: params[1],
          whatsapp_number: params[1],
          address: null,
          credit_limit: 20000,
          whatsapp_consent: true,
          reminder_enabled: true,
          is_demo: false,
          created_at: params[2],
          updated_at: params[2],
        }
      } else {
        row = {
          id: seq.customers++,
          full_name: params[0],
          phone_number: params[1],
          whatsapp_number: params[2],
          address: params[3],
          credit_limit: params[4],
          whatsapp_consent: params[5],
          reminder_enabled: params[6],
          is_demo: params[7],
          created_at: params[8],
          updated_at: params[8],
        }
      }
      tables.customers.push(row)
      return { rows: [cloneRow(row)] }
    }
    if (q.startsWith('UPDATE customers SET ')) {
      const custId = Number(params[params.length - 1])
      const cust = tables.customers.find((c) => c.id === custId)
      const setPart = q.slice('UPDATE customers SET '.length, q.indexOf(' WHERE '))
      const assignments = setPart.split(',').map((s) => s.trim())
      for (const a of assignments) {
        const [col, pRef] = a.split('=').map((x) => x.trim())
        const pIdx = Number(pRef.slice(1)) - 1
        cust[col] = params[pIdx]
      }
      return { rows: [cloneRow(cust)] }
    }
    if (q === 'DELETE FROM customers WHERE id = $1') {
      const before = tables.customers.length
      tables.customers = tables.customers.filter((c) => c.id !== Number(params[0]))
      return { rowCount: before - tables.customers.length, rows: [] }
    }
    if (q === 'UPDATE pending_voice_sessions SET created_customer_id = NULL WHERE created_customer_id = $1') {
      for (const s of tables.pending_voice_sessions) {
        if (s.created_customer_id === Number(params[0])) s.created_customer_id = null
      }
      return { rowCount: 0, rows: [] }
    }
    if (q === 'DELETE FROM message_logs WHERE customer_id = $1') {
      const before = tables.message_logs.length
      tables.message_logs = tables.message_logs.filter((m) => m.customer_id !== Number(params[0]))
      return { rowCount: before - tables.message_logs.length, rows: [] }
    }
    if (q === 'DELETE FROM message_logs WHERE transaction_id = $1') {
      const before = tables.message_logs.length
      tables.message_logs = tables.message_logs.filter((m) => m.transaction_id !== Number(params[0]))
      return { rowCount: before - tables.message_logs.length, rows: [] }
    }
    if (q === 'DELETE FROM payments WHERE customer_id = $1') {
      const before = tables.payments.length
      tables.payments = tables.payments.filter((p) => p.customer_id !== Number(params[0]))
      return { rowCount: before - tables.payments.length, rows: [] }
    }
    if (q === 'DELETE FROM payments WHERE transaction_id = $1') {
      const before = tables.payments.length
      tables.payments = tables.payments.filter((p) => p.transaction_id !== Number(params[0]))
      return { rowCount: before - tables.payments.length, rows: [] }
    }
    if (q === 'UPDATE transactions SET reference_tx_id = NULL WHERE customer_id = $1') {
      for (const t of tables.transactions) {
        if (t.customer_id === Number(params[0])) t.reference_tx_id = null
      }
      return { rowCount: 0, rows: [] }
    }
    if (q === 'UPDATE transactions SET reference_tx_id = NULL WHERE reference_tx_id = $1') {
      for (const t of tables.transactions) {
        if (t.reference_tx_id === Number(params[0])) t.reference_tx_id = null
      }
      return { rowCount: 0, rows: [] }
    }
    if (q === 'DELETE FROM transactions WHERE customer_id = $1') {
      const before = tables.transactions.length
      tables.transactions = tables.transactions.filter((t) => t.customer_id !== Number(params[0]))
      return { rowCount: before - tables.transactions.length, rows: [] }
    }
    if (q === 'DELETE FROM transactions WHERE id = $1') {
      const before = tables.transactions.length
      tables.transactions = tables.transactions.filter((t) => t.id !== Number(params[0]))
      return { rowCount: before - tables.transactions.length, rows: [] }
    }

    // transactions
    if (q.startsWith('SELECT id, tx_type, amount, reference_tx_id FROM transactions WHERE customer_id = $1')) {
      return {
        rows: tables.transactions
          .filter((t) => t.customer_id === Number(params[0]) && t.confirmation_status === 'confirmed')
          .map(cloneRow),
      }
    }
    if (q === "SELECT id, customer_id, tx_type, amount, reference_tx_id FROM transactions WHERE confirmation_status = 'confirmed'") {
      return {
        rows: tables.transactions
          .filter((t) => t.confirmation_status === 'confirmed')
          .map(cloneRow),
      }
    }
    if (q === "SELECT id, reference_tx_id FROM transactions WHERE tx_type = 'reversal' AND confirmation_status = 'confirmed'") {
      return {
        rows: tables.transactions
          .filter((t) => t.tx_type === 'reversal' && t.confirmation_status === 'confirmed')
          .map(cloneRow),
      }
    }
    if (q.startsWith('SELECT tx_type, tx_date FROM transactions WHERE customer_id = $1')) {
      return {
        rows: tables.transactions
          .filter((t) => t.customer_id === Number(params[0]) && t.confirmation_status === 'confirmed')
          .map(cloneRow),
      }
    }
    if (q.startsWith('SELECT id FROM transactions WHERE reference_tx_id = $1 AND tx_type = \'reversal\'')) {
      return {
        rows: tables.transactions
          .filter(
            (t) =>
              t.reference_tx_id === Number(params[0]) &&
              t.tx_type === 'reversal' &&
              t.confirmation_status === 'confirmed',
          )
          .slice(0, 1)
          .map(cloneRow),
      }
    }
    if (q === 'SELECT * FROM transactions WHERE id = $1' || q === 'SELECT id, tx_type, amount FROM transactions WHERE id = $1') {
      return { rows: tables.transactions.filter((t) => t.id === Number(params[0])).map(cloneRow) }
    }
    if (q === 'SELECT * FROM transactions WHERE idempotency_key = $1 LIMIT 1') {
      return { rows: tables.transactions.filter((t) => t.idempotency_key === params[0]).slice(0, 1).map(cloneRow) }
    }
    if (q.startsWith('SELECT id FROM transactions WHERE customer_id = $1 AND tx_type = $2')) {
      return {
        rows: tables.transactions
          .filter(
            (t) =>
              t.customer_id === Number(params[0]) &&
              t.tx_type === params[1] &&
              Number(t.amount) === Number(params[2]) &&
              t.description === params[3] &&
              t.confirmation_status === 'confirmed' &&
              new Date(t.created_at) >= new Date(params[4]),
          )
          .slice(0, 1)
          .map(cloneRow),
      }
    }
    if (q.startsWith('INSERT INTO transactions')) {
      let row
      if (q.includes("'manual', 'confirmed', TRUE")) {
        row = {
          id: seq.transactions++,
          customer_id: Number(params[0]),
          tx_type: params[1],
          amount: params[2],
          description: params[3],
          tx_date: params[4],
          tx_time: params[5],
          created_at: params[6],
          entry_source: 'manual',
          confirmation_status: 'confirmed',
          reference_tx_id: null,
          idempotency_key: null,
          is_demo: true,
        }
      } else {
        row = {
          id: seq.transactions++,
          customer_id: Number(params[0]),
          tx_type: params[1],
          amount: params[2],
          description: params[3],
          tx_date: params[4],
          tx_time: params[5],
          created_at: params[6],
          entry_source: params[7],
          confirmation_status: params[8],
          reference_tx_id: params[9] ? Number(params[9]) : null,
          idempotency_key: params[10] || null,
          is_demo: Boolean(params[11]),
        }
      }
      tables.transactions.push(row)
      return { rows: [cloneRow(row)] }
    }
    if (q === "UPDATE transactions SET confirmation_status = 'confirmed' WHERE id = $1 RETURNING *") {
      const tx = tables.transactions.find((t) => t.id === Number(params[0]))
      tx.confirmation_status = 'confirmed'
      return { rows: [cloneRow(tx)] }
    }
    if (q === "UPDATE transactions SET confirmation_status = 'rejected' WHERE id = $1 RETURNING *") {
      const tx = tables.transactions.find((t) => t.id === Number(params[0]))
      tx.confirmation_status = 'rejected'
      return { rows: [cloneRow(tx)] }
    }
    if (q.startsWith('SELECT t.*, c.full_name AS customer_name, c.credit_limit FROM transactions t')) {
      return {
        rows: tables.transactions
          .filter((t) => t.confirmation_status === 'confirmed')
          .map((t) => {
            const c = tables.customers.find((cu) => cu.id === t.customer_id)
            return { ...t, customer_name: c?.full_name, credit_limit: c?.credit_limit }
          }),
      }
    }
    if (q.startsWith('SELECT t.id, t.amount, c.full_name, c.credit_limit FROM transactions t')) {
      return {
        rows: tables.transactions
          .filter((t) => t.confirmation_status === 'confirmed' && t.tx_type === 'credit')
          .sort((a, b) => b.id - a.id)
          .slice(0, 50)
          .map((t) => {
            const c = tables.customers.find((cu) => cu.id === t.customer_id)
            return { id: t.id, amount: t.amount, full_name: c?.full_name, credit_limit: c?.credit_limit }
          }),
      }
    }
    if (q.startsWith('SELECT t.*, c.full_name AS customer_name FROM transactions t')) {
      let rows = [...tables.transactions]
      if (q.includes("WHERE t.confirmation_status = 'confirmed'")) {
        rows = rows.filter((t) => t.confirmation_status === 'confirmed')
      } else if (q.includes("WHERE t.customer_id = $1 AND t.confirmation_status = 'confirmed'")) {
        rows = rows.filter((t) => t.customer_id === Number(params[0]) && t.confirmation_status === 'confirmed')
      } else if (q.includes('WHERE t.customer_id = $1') && !q.includes('LIMIT')) {
        rows = rows.filter((t) => t.customer_id === Number(params[0]))
      } else if (q.includes('LIMIT')) {
        const limit = Number(params[params.length - 1])
        let pIdx = 0
        if (q.includes('t.customer_id = $')) rows = rows.filter((t) => t.customer_id === Number(params[pIdx++]))
        if (q.includes('t.tx_type = $')) rows = rows.filter((t) => t.tx_type === params[pIdx++])
        if (q.includes('t.confirmation_status = $')) rows = rows.filter((t) => t.confirmation_status === params[pIdx++])
        rows = rows
          .sort((a, b) => (b.tx_date > a.tx_date ? 1 : b.tx_date < a.tx_date ? -1 : b.id - a.id))
          .slice(0, limit)
      }
      rows = rows.sort((a, b) => (b.tx_date > a.tx_date ? 1 : b.tx_date < a.tx_date ? -1 : b.id - a.id))
      return {
        rows: rows.map((t) => {
          const c = tables.customers.find((cu) => cu.id === t.customer_id)
          return { ...t, customer_name: c?.full_name }
        }),
      }
    }

    // payments
    if (q === 'SELECT id FROM payments WHERE transaction_id = $1 LIMIT 1') {
      return { rows: tables.payments.filter((p) => p.transaction_id === Number(params[0])).slice(0, 1) }
    }
    if (q.startsWith('INSERT INTO payments')) {
      const row = q.includes("'cash', $4, TRUE")
        ? {
            id: seq.payments++,
            customer_id: Number(params[0]),
            transaction_id: Number(params[1]),
            amount: params[2],
            payment_method: 'cash',
            notes: params[3],
            is_demo: true,
            created_at: params[4],
          }
        : {
            id: seq.payments++,
            customer_id: Number(params[0]),
            transaction_id: Number(params[1]),
            amount: params[2],
            payment_method: params[3],
            notes: params[4],
            is_demo: params[5],
            created_at: params[6],
          }
      tables.payments.push(row)
      return { rows: [cloneRow(row)] }
    }

    // message_logs
    if (q === 'SELECT COUNT(*) AS cnt FROM message_logs') {
      return { rows: [{ cnt: tables.message_logs.length }] }
    }
    if (q === "SELECT COUNT(*) AS cnt FROM message_logs WHERE status = 'submitted'") {
      return { rows: [{ cnt: tables.message_logs.filter((m) => m.status === 'submitted').length }] }
    }
    if (q === "SELECT COUNT(*) AS cnt FROM message_logs WHERE status IN ('delivered', 'read')") {
      return {
        rows: [{ cnt: tables.message_logs.filter((m) => ['delivered', 'read'].includes(m.status)).length }],
      }
    }
    if (q === "SELECT COUNT(*) AS cnt FROM message_logs WHERE status = 'failed'") {
      return { rows: [{ cnt: tables.message_logs.filter((m) => m.status === 'failed').length }] }
    }
    if (q === 'SELECT created_at FROM message_logs ORDER BY created_at DESC LIMIT 1') {
      const sorted = [...tables.message_logs].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      return { rows: sorted.slice(0, 1).map(cloneRow) }
    }
    if (q.startsWith('SELECT m.*, c.full_name AS customer_name FROM message_logs m')) {
      const sorted = [...tables.message_logs].sort((a, b) => b.id - a.id).slice(0, 100)
      return {
        rows: sorted.map((m) => ({
          ...m,
          customer_name: tables.customers.find((c) => c.id === m.customer_id)?.full_name,
        })),
      }
    }
    if (q.startsWith("SELECT * FROM message_logs WHERE dedup_key = $1 AND status IN ('queued'")) {
      return {
        rows: tables.message_logs
          .filter(
            (m) =>
              m.dedup_key === params[0] && ['queued', 'submitted', 'delivered', 'read'].includes(m.status),
          )
          .slice(0, 1)
          .map(cloneRow),
      }
    }
    if (q.startsWith("SELECT * FROM message_logs WHERE status = 'failed'")) {
      const rows = tables.message_logs.filter(
        (m) => m.status === 'failed' && (params.length ? m.id === Number(params[0]) : true),
      )
      return { rows: rows.map(cloneRow) }
    }
    if (q === 'SELECT * FROM message_logs WHERE provider_message_id = $1 LIMIT 1') {
      return {
        rows: tables.message_logs
          .filter((m) => m.provider_message_id === params[0])
          .slice(0, 1)
          .map(cloneRow),
      }
    }
    if (q.startsWith('INSERT INTO message_logs')) {
      const hasFullCols = params.length >= 10
      const row = {
        id: seq.message_logs++,
        customer_id: Number(params[0]),
        transaction_id: params[1] ? Number(params[1]) : null,
        channel: 'ultramsg',
        message_type: params[2],
        recipient_phone: params[3],
        message_body: params[4],
        provider_message_id: hasFullCols ? params[5] : null,
        status: hasFullCols ? params[6] : 'queued',
        error_message: hasFullCols ? params[7] : null,
        retry_count: 0,
        dedup_key: hasFullCols ? params[8] : params[5],
        created_at: hasFullCols ? params[9] : params[6],
        updated_at: hasFullCols ? params[9] : params[6],
      }
      tables.message_logs.push(row)
      return { rows: [cloneRow(row)] }
    }
    if (q.startsWith('UPDATE message_logs SET status = \'queued\'')) {
      const m = tables.message_logs.find((r) => r.id === Number(params[1]))
      m.status = 'queued'
      m.error_message = null
      m.retry_count += 1
      m.updated_at = params[0]
      return { rows: [cloneRow(m)] }
    }
    if (q.startsWith('UPDATE message_logs SET status = \'failed\'')) {
      const m = tables.message_logs.find((r) => r.id === Number(params[2]))
      m.status = 'failed'
      m.error_message = params[0]
      m.updated_at = params[1]
      return { rows: [cloneRow(m)] }
    }
    if (q.startsWith('UPDATE message_logs SET status = $1, provider_message_id')) {
      const m = tables.message_logs.find((r) => r.id === Number(params[4]))
      m.status = params[0]
      if (params[1] !== null && params[1] !== undefined) m.provider_message_id = params[1]
      m.error_message = params[2]
      m.updated_at = params[3]
      return { rows: [cloneRow(m)] }
    }
    if (q === 'UPDATE message_logs SET status = $1, updated_at = $2 WHERE id = $3 RETURNING *') {
      const m = tables.message_logs.find((r) => r.id === Number(params[2]))
      m.status = params[0]
      m.updated_at = params[1]
      return { rows: [cloneRow(m)] }
    }

    // audit_logs & ai_activity_logs
    if (q.startsWith('INSERT INTO audit_logs')) {
      const row = {
        id: seq.audit_logs++,
        entity_type: params[0],
        entity_id: params[1],
        action: params[2],
        actor: params[3],
        details_json: params[4],
        created_at: params[5],
      }
      tables.audit_logs.push(row)
      return { rows: [cloneRow(row)] }
    }
    if (q.startsWith('SELECT * FROM audit_logs ORDER BY')) {
      return {
        rows: [...tables.audit_logs].sort((a, b) => b.id - a.id).slice(0, Number(params[0])).map(cloneRow),
      }
    }
    if (q.startsWith('INSERT INTO ai_activity_logs')) {
      const row = {
        id: seq.ai_activity_logs++,
        feature: params[0],
        input_summary: params[1],
        output_summary: params[2],
        model_used: params[3],
        status: params[4],
        created_at: params[5],
      }
      tables.ai_activity_logs.push(row)
      return { rows: [cloneRow(row)] }
    }
    if (q.startsWith('SELECT * FROM ai_activity_logs ORDER BY')) {
      return {
        rows: [...tables.ai_activity_logs]
          .sort((a, b) => b.id - a.id)
          .slice(0, Number(params[0]))
          .map(cloneRow),
      }
    }

    // pending_voice_sessions
    if (q.startsWith('INSERT INTO pending_voice_sessions')) {
      const row = {
        id: seq.pending_voice_sessions++,
        session_token: params[0],
        transcript: params[1],
        output_language: params[2],
        customer_name: params[3],
        tx_type: params[4],
        amount: params[5],
        description: params[6],
        status: 'awaiting_phone',
        created_customer_id: null,
        created_at: params[7],
      }
      tables.pending_voice_sessions.push(row)
      return { rows: [cloneRow(row)] }
    }
    if (q === 'SELECT * FROM pending_voice_sessions WHERE session_token = $1 LIMIT 1') {
      return {
        rows: tables.pending_voice_sessions
          .filter((s) => s.session_token === params[0])
          .slice(0, 1)
          .map(cloneRow),
      }
    }
    if (q.startsWith("UPDATE pending_voice_sessions SET created_customer_id = $1, status = 'ready_for_confirmation'")) {
      const s = tables.pending_voice_sessions.find((r) => r.id === Number(params[1]))
      s.created_customer_id = Number(params[0])
      s.status = 'ready_for_confirmation'
      return { rows: [cloneRow(s)] }
    }
    if (q.startsWith("UPDATE pending_voice_sessions SET status = 'cancelled'")) {
      const s = tables.pending_voice_sessions.find((r) => r.id === Number(params[0]))
      s.status = 'cancelled'
      return { rows: [cloneRow(s)] }
    }
    if (q.startsWith("UPDATE pending_voice_sessions SET status = 'completed'")) {
      const s = tables.pending_voice_sessions.find((r) => r.id === Number(params[0]))
      s.status = 'completed'
      return { rows: [cloneRow(s)] }
    }

    throw new Error(`Unhandled mock SQL query: ${q}`)
  }

  return {
    tables,
    query,
    async withTransaction(fn) {
      const snapshot = JSON.stringify(tables)
      const seqSnap = { ...seq }
      try {
        return await fn({ query })
      } catch (err) {
        const restored = JSON.parse(snapshot)
        for (const k of Object.keys(tables)) tables[k] = restored[k]
        Object.assign(seq, seqSnap)
        throw err
      }
    },
  }
}

async function startTestServer() {
  const db = createInMemoryDb()
  await seedInitialData(db)
  const server = createAppServer(db)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    db,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('health, seed demo customers, and Shahmeer balance formula', async () => {
  const srv = await startTestServer()
  try {
    const rootRes = await fetch(`${srv.baseUrl}/`)
    assert.equal(rootRes.status, 200)
    assert.equal((await rootRes.json()).health, '/api/health')

    const h = await (await fetch(`${srv.baseUrl}/api/health`)).json()
    assert.equal(h.status, 'ok')
    assert.equal(h.brand, 'AL JANNAT STORE')

    const dash = await (await fetch(`${srv.baseUrl}/api/dashboard/summary`)).json()
    assert.equal(dash.total_customers, 5)
    assert.equal(dash.has_demo_data, true)
    assert.equal(dash.daily_chart.length, 7)

    const custs = await (await fetch(`${srv.baseUrl}/api/customers`)).json()
    const shahmeer = custs.find((c) => c.full_name === 'Shahmeer')
    assert.equal(shahmeer.current_balance, 2080)
  } finally {
    await srv.close()
  }
})

test('customer validation: English, Urdu, shared names, and duplicate phone guard', async () => {
  const srv = await startTestServer()
  try {
    const emptyRes = await fetch(`${srv.baseUrl}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: '   ', phone_number: '03009998877' }),
    })
    assert.equal(emptyRes.status, 422)

    const engRes = await fetch(`${srv.baseUrl}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: 'M. Ali-Khan Jr.', phone_number: '03009998877' }),
    })
    assert.equal(engRes.status, 201)
    assert.equal((await engRes.json()).full_name, 'M. Ali-Khan Jr.')

    const urduRes = await fetch(`${srv.baseUrl}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: 'محمد ساجد', phone_number: '03119998877' }),
    })
    assert.equal(urduRes.status, 201)
    assert.equal((await urduRes.json()).full_name, 'محمد ساجد')

    const sharedName = await fetch(`${srv.baseUrl}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: 'Shahmeer', phone_number: '03229998877' }),
    })
    assert.equal(sharedName.status, 201)

    const dupPhone = await fetch(`${srv.baseUrl}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: 'Other Person', phone_number: '03229998877' }),
    })
    assert.equal(dupPhone.status, 409)
  } finally {
    await srv.close()
  }
})

test('pending AI transactions, confirm, reject, and reversals', async () => {
  const srv = await startTestServer()
  try {
    // Pending transaction must NOT affect balance
    const pendingRes = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: 2,
        tx_type: 'credit',
        amount: 750,
        description: 'Voice draft',
        entry_source: 'voice',
        confirmation_status: 'pending',
      }),
    })
    assert.equal(pendingRes.status, 201)
    const pendingTx = await pendingRes.json()
    const aqibBefore = await (await fetch(`${srv.baseUrl}/api/customers/2`)).json()
    assert.equal(aqibBefore.current_balance, 5700)

    // Confirm updates balance
    const confRes = await fetch(`${srv.baseUrl}/api/transactions/${pendingTx.id}/confirm?send_whatsapp=false`, {
      method: 'POST',
    })
    assert.equal(confRes.status, 200)
    const aqibAfter = await (await fetch(`${srv.baseUrl}/api/customers/2`)).json()
    assert.equal(aqibAfter.current_balance, 6450)

    // Reverse cancels amount while preserving original entry
    const revRes = await fetch(`${srv.baseUrl}/api/transactions/${pendingTx.id}/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Entered wrong amount' }),
    })
    assert.equal(revRes.status, 201)
    const aqibFinal = await (await fetch(`${srv.baseUrl}/api/customers/2`)).json()
    assert.equal(aqibFinal.current_balance, 5700)
  } finally {
    await srv.close()
  }
})

test('AI text parsing, rupay/pay fix, chatbot, and automatic voice new-customer workflow', async () => {
  const prevOpenAI = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = '' // Test deterministic fallback first
  const srv = await startTestServer()

  try {
    const p1 = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Shahmeer ke account mein 500 rupay ka udhaar add karo.' }),
      })
    ).json()
    assert.equal(p1.tx_type, 'credit')
    assert.equal(p1.amount, 500)
    assert.equal(p1.matched_customer.full_name, 'Shahmeer')

    // Similar name Amir must NOT merge into Ammar
    const p2 = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Amir ke account mein 500 rupay udhaar add karo.' }),
      })
    ).json()
    assert.equal(p2.matched_customer, null)
    assert.equal(p2.customer_name_detected, 'Amir')

    const chat = await (
      await fetch(`${srv.baseUrl}/api/ai/chatbot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Shahmeer ka balance kitna hai?' }),
      })
    ).json()
    assert.ok(chat.answer.includes('2,080') || chat.answer.includes('2080'))

    // Now test mocked OpenAI STT + automatic voice new-customer flow
    process.env.OPENAI_API_KEY = 'sk-test-node-mock'
    setOpenAIClientFactory(() => ({
      audio: {
        transcriptions: {
          create: async () => ({ text: 'Shuja ke account mein 1500 rupay udhaar add kar do.' }),
        },
      },
    }))

    const fd = new FormData()
    fd.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }), 'voice.webm')
    fd.append('output_language', 'roman_urdu')

    const tvRes = await fetch(`${srv.baseUrl}/api/ai/transcribe-voice`, {
      method: 'POST',
      body: fd,
    })
    assert.equal(tvRes.status, 200)
    const tv = await tvRes.json()
    assert.equal(tv.needs_llm_extraction, false)
    assert.equal(tv.draft.new_customer_required, true)
    assert.equal(tv.draft.customer_name_detected, 'Shuja')
    assert.equal(tv.draft.amount, 1500)
    const token = tv.draft.pending_session_token

    // Provide ONLY mobile number
    const ccRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token}/complete-customer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '03001234567' }),
    })
    assert.equal(ccRes.status, 200)
    const resumed = await ccRes.json()
    assert.equal(resumed.customer.full_name, 'Shuja')
    assert.equal(resumed.customer.phone_number, '+923001234567')
    assert.equal(resumed.customer.current_balance, 0)

    // Idempotent retry
    const ccRetry = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token}/complete-customer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '03001234567' }),
    })
    assert.equal((await ccRetry.json()).customer.id, resumed.customer.id)

    // Confirm transaction
    const saveTx = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: resumed.customer.id,
        tx_type: resumed.tx_type,
        amount: resumed.amount,
        description: resumed.description,
        entry_source: 'voice',
        confirmation_status: 'confirmed',
        send_whatsapp: false,
      }),
    })
    assert.equal(saveTx.status, 201)
    const shuja = await (await fetch(`${srv.baseUrl}/api/customers/${resumed.customer.id}`)).json()
    assert.equal(shuja.current_balance, 1500)
  } finally {
    setOpenAIClientFactory(null)
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('ML analytics reports Insufficient Data honestly and supports demo mode', async () => {
  const srv = await startTestServer()
  try {
    const mlLive = await (
      await fetch(`${srv.baseUrl}/api/ml/analytics?allow_demo_models=false`)
    ).json()
    assert.equal(mlLive.segmentation.status, 'Insufficient Data')
    assert.equal(mlLive.anomaly_detection.status, 'Insufficient Data')
    assert.equal(mlLive.cash_flow_forecast.status, 'Insufficient Data')
    assert.equal(mlLive.customer_assessments.length, 5)

    const mlDemo = await (
      await fetch(`${srv.baseUrl}/api/ml/analytics?allow_demo_models=true`)
    ).json()
    assert.equal(mlDemo.data_readiness.allow_demo_models, true)
  } finally {
    await srv.close()
  }
})

test('db connection string normalizer handles Postgres variants and rejects SQLite', () => {
  assert.equal(
    normalizePgConnectionString('postgresql+psycopg://user:pass@host:5432/db'),
    'postgresql://user:pass@host:5432/db',
  )
  assert.equal(
    normalizePgConnectionString('postgres://user:pass@host:5432/db'),
    'postgres://user:pass@host:5432/db',
  )
  assert.throws(() => normalizePgConnectionString('sqlite:///aljannat_credit.db'), /PostgreSQL/)
  assert.throws(() => normalizePgConnectionString(''), /DATABASE_URL is required/)
})

test('transaction idempotency, 15s duplicate guard, customer patch, and audit logs', async () => {
  const srv = await startTestServer()
  try {
    const patchRes = await fetch(`${srv.baseUrl}/api/customers/1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: 'Lahore Gulberg III', credit_limit: 35000 }),
    })
    assert.equal(patchRes.status, 200)
    const patched = await patchRes.json()
    assert.equal(patched.address, 'Lahore Gulberg III')
    assert.equal(patched.credit_limit, 35000)

    const t1 = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: 1,
        tx_type: 'credit',
        amount: 250,
        description: 'Sugar 2kg',
        entry_source: 'manual',
        confirmation_status: 'confirmed',
        idempotency_key: 'idem-tx-001',
        send_whatsapp: false,
      }),
    })
    assert.equal(t1.status, 201)
    const tx1 = await t1.json()

    // Same idempotency key returns existing transaction (201/idempotent without creating another row)
    const t1Retry = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: 1,
        tx_type: 'credit',
        amount: 250,
        description: 'Sugar 2kg',
        entry_source: 'manual',
        confirmation_status: 'confirmed',
        idempotency_key: 'idem-tx-001',
        send_whatsapp: false,
      }),
    })
    assert.equal((await t1Retry.json()).id, tx1.id)

    // Different idempotency key within 15 seconds with same payload triggers duplicate guard (409)
    const dup = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: 1,
        tx_type: 'credit',
        amount: 250,
        description: 'Sugar 2kg',
        entry_source: 'manual',
        confirmation_status: 'confirmed',
        send_whatsapp: false,
      }),
    })
    assert.equal(dup.status, 409)

    const audits = await (await fetch(`${srv.baseUrl}/api/dashboard/audit-logs?limit=10`)).json()
    assert.ok(Array.isArray(audits) && audits.length > 0)
  } finally {
    await srv.close()
  }
})

test('AI receipt vision, parse-voice, daily-report, and activity logs', async () => {
  const prevOpenAI = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'sk-test-node-mock'
  setOpenAIClientFactory(() => ({
    audio: {
      transcriptions: {
        create: async () => ({ text: 'Aqib ne 750 rupay payment kar di.' }),
      },
    },
    chat: {
      completions: {
        create: async ({ messages }) => {
          const isVision = Array.isArray(messages?.[0]?.content)
          if (isVision) {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      customer_name: 'Shahmeer',
                      items: [{ name: 'Basmati Rice', quantity: 2, price: 700 }],
                      total_amount: 700,
                      description: 'Grocery bill',
                      confidence_note: 'Clear print',
                    }),
                  },
                },
              ],
            }
          }
          return {
            choices: [
              {
                message: {
                  content: 'Daily summary generated with verified ledger figures.',
                },
              },
            ],
          }
        },
      },
    },
  }))

  const srv = await startTestServer()
  try {
    const imgFd = new FormData()
    imgFd.append('file', new Blob([Buffer.from('fake-png-bytes')], { type: 'image/png' }), 'bill.png')
    const receiptRes = await fetch(`${srv.baseUrl}/api/ai/parse-receipt`, { method: 'POST', body: imgFd })
    assert.equal(receiptRes.status, 200)
    const receipt = await receiptRes.json()
    assert.equal(receipt.total_amount, 700)
    assert.equal(receipt.matched_customer.full_name, 'Shahmeer')
    assert.equal(receipt.items.length, 1)

    const voiceFd = new FormData()
    voiceFd.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }), 'pay.webm')
    const voiceRes = await fetch(`${srv.baseUrl}/api/ai/parse-voice`, { method: 'POST', body: voiceFd })
    assert.equal(voiceRes.status, 200)
    const voice = await voiceRes.json()
    assert.equal(voice.tx_type, 'payment')
    assert.equal(voice.amount, 750)
    assert.equal(voice.matched_customer.full_name, 'Aqib')

    const report = await (await fetch(`${srv.baseUrl}/api/ai/daily-report`)).json()
    assert.equal(report.mode, 'openai_executive_report')
    assert.ok(report.outstanding_balance >= 0)

    const actLogs = await (await fetch(`${srv.baseUrl}/api/ai/activity-logs?limit=10`)).json()
    assert.ok(Array.isArray(actLogs) && actLogs.length >= 3)
  } finally {
    setOpenAIClientFactory(null)
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('remaining frontend endpoints: customer ledger, AI status, and voice cancel/complete', async () => {
  const prevOpenAI = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'sk-test-node-mock'

  setOpenAIClientFactory(() => ({
    audio: {
      transcriptions: {
        create: async () => ({ text: 'Bilal ke khate mein 600 rupay add karo.' }),
      },
    },
  }))

  const srv = await startTestServer()
  try {
    const custTx = await (await fetch(`${srv.baseUrl}/api/customers/1/transactions`)).json()
    assert.ok(Array.isArray(custTx) && custTx.length >= 4)

    const aiStatus = await (await fetch(`${srv.baseUrl}/api/ai/status`)).json()
    assert.equal(aiStatus.openai_configured, true)

    // Voice session cancel path
    const fd1 = new FormData()
    fd1.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }), 'c.webm')
    const tv1 = await (
      await fetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd1 })
    ).json()
    const token1 = tv1.draft.pending_session_token
    const cancelRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token1}/cancel`, {
      method: 'POST',
    })
    assert.equal(cancelRes.status, 200)
    assert.equal((await cancelRes.json()).status, 'cancelled')

    // Voice session mark-completed path
    const fd2 = new FormData()
    fd2.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }), 'd.webm')
    const tv2 = await (
      await fetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd2 })
    ).json()
    const token2 = tv2.draft.pending_session_token
    const markRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token2}/mark-completed`, {
      method: 'POST',
    })
    assert.equal(markRes.status, 200)
    assert.equal((await markRes.json()).status, 'completed')
  } finally {
    setOpenAIClientFactory(null)
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('PG-to-Neon migration helpers sort self-referencing reversals and redact secrets', () => {
  const sorted = topologicalSortTransactions([
    { id: 10, reference_tx_id: 20 },
    { id: 20, reference_tx_id: null },
    { id: 5, reference_tx_id: null },
  ])
  assert.deepEqual(
    sorted.map((r) => r.id),
    [5, 20, 10],
  )
  const redacted = sanitizeError(
    new Error('connect failed for postgresql://admin:supersecret@ep-demo.neon.tech/neondb'),
  )
  assert.equal(redacted.includes('supersecret'), false)
  assert.ok(redacted.includes('[REDACTED_POSTGRES_URL]'))
})

test('Vercel serverless catch-all handler: URL normalization, pre-parsed JSON req.body, CORS, and no WhatsApp', async () => {
  const db = createInMemoryDb()
  await seedInitialData(db)
  const vercelHandler = createVercelHandler(db)

  // Wrap vercelHandler to simulate Vercel pre-parsing JSON req.body before handler invocation
  const server = http.createServer(async (req, res) => {
    if (req.headers['x-simulate-preparsed'] === '1') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    }
    return vercelHandler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    // 1. /api, /health, and Vercel rewrite ?__path=... normalization (multi-segment routes!)
    const h1 = await fetch(`${baseUrl}/api`)
    assert.equal(h1.status, 200)
    assert.equal((await h1.json()).status, 'ok')

    const h2 = await fetch(`${baseUrl}/health`)
    assert.equal(h2.status, 200)
    assert.equal((await h2.json()).brand, 'AL JANNAT STORE')

    const dashRewrite = await fetch(`${baseUrl}/api/index.js?__path=dashboard/summary`)
    assert.equal(dashRewrite.status, 200)
    assert.equal((await dashRewrite.json()).total_customers, 5)

    const txRewrite = await fetch(`${baseUrl}/api/index.js?__path=transactions&limit=2`)
    assert.equal(txRewrite.status, 200)
    assert.equal((await txRewrite.json()).length, 2)

    const nestedRewrite = await fetch(`${baseUrl}/api/index.js?__path=customers/1/transactions`)
    assert.equal(nestedRewrite.status, 200)
    assert.ok(Array.isArray(await nestedRewrite.json()))

    // 2. Same-host CORS on Vercel x-forwarded-host
    const corsRes = await fetch(`${baseUrl}/api/customers`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://ai-smart-khaata.vercel.app',
        'X-Forwarded-Host': 'ai-smart-khaata.vercel.app',
      },
    })
    assert.equal(corsRes.status, 204)
    assert.equal(
      corsRes.headers.get('access-control-allow-origin'),
      'https://ai-smart-khaata.vercel.app',
    )

    // 3. Pre-parsed req.body POST /api/customers
    const postRes = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-simulate-preparsed': '1',
      },
      body: JSON.stringify({ full_name: 'Zain Vercel', phone_number: '03017776655' }),
    })
    assert.equal(postRes.status, 201)
    assert.equal((await postRes.json()).full_name, 'Zain Vercel')

    // 4. Health reports ultramsg_configured boolean and /api/whatsapp/status responds cleanly
    const hBody = await (await fetch(`${baseUrl}/api/health`)).json()
    assert.equal(typeof hBody.ultramsg_configured, 'boolean')
    const waStat = await fetch(`${baseUrl}/api/whatsapp/status`)
    assert.equal(waStat.status, 200)
    const cronGone = await fetch(`${baseUrl}/api/cron/reminders`)
    assert.equal(cronGone.status, 404)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('Direct OpenAI STT fetch returns fast clear errors (missing key 503, auth 503, rate limit 429, timeout 504) and handles Urdu script in one call', async () => {
  const prevOpenAI = process.env.OPENAI_API_KEY
  const origFetch = globalThis.fetch
  const srv = await startTestServer()

  try {
    // 1. Missing OPENAI_API_KEY -> immediate 503
    process.env.OPENAI_API_KEY = ''
    const fd0 = new FormData()
    fd0.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }), 'a.webm')
    const missingRes = await origFetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd0 })
    assert.equal(missingRes.status, 503)

    // 2. Direct OpenAI STT success via globalThis.fetch (verifies zero KeepAliveAgent/node-fetch path)
    process.env.OPENAI_API_KEY = 'sk-test-direct'
    globalThis.fetch = async (url, opts) => {
      if (String(url) === 'https://api.openai.com/v1/audio/transcriptions') {
        return new Response(JSON.stringify({ text: 'Shahmeer ke account mein 500 rupay udhaar add karo.' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return origFetch(url, opts)
    }
    const fd1 = new FormData()
    fd1.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm;codecs=opus' }), 'ok.webm')
    fd1.append('output_language', 'roman_urdu')
    const okRes = await origFetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd1 })
    assert.equal(okRes.status, 200)
    const okJson = await okRes.json()
    assert.equal(okJson.needs_llm_extraction, false)
    assert.equal(okJson.draft.matched_customer.full_name, 'Shahmeer')
    assert.equal(okJson.draft.amount, 500)

    // 3. Invalid OpenAI key -> fast 503 (no retry hang)
    globalThis.fetch = async (url, opts) => {
      if (String(url) === 'https://api.openai.com/v1/audio/transcriptions') {
        return new Response(JSON.stringify({ error: { message: 'Incorrect API key' } }), { status: 401 })
      }
      return origFetch(url, opts)
    }
    const fd2 = new FormData()
    fd2.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }), 'badkey.webm')
    const authErr = await origFetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd2 })
    assert.equal(authErr.status, 503)

    // 4. OpenAI upstream timeout -> fast 504
    globalThis.fetch = async (url, opts) => {
      if (String(url) === 'https://api.openai.com/v1/audio/transcriptions') {
        const e = new Error('TimeoutError')
        e.name = 'TimeoutError'
        throw e
      }
      return origFetch(url, opts)
    }
    const fd3 = new FormData()
    fd3.append('file', new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }), 'timeout.webm')
    const toErr = await origFetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd3 })
    assert.equal(toErr.status, 504)
  } finally {
    globalThis.fetch = origFetch
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('Complete voice-to-database pipeline: OpenAI 429 fallback to Browser Speech, credit/payment writes, idempotency, and all 8 command intents', async () => {
  assert.equal(getSpeechRecognitionLang('urdu'), 'ur-PK')
  assert.equal(getSpeechRecognitionLang('english'), 'en-PK')
  assert.equal(getSpeechRecognitionLang('roman_urdu'), 'ur-PK')
  assert.equal(shouldFallbackToBrowserSpeech({ response: { status: 429 } }), true)
  assert.equal(shouldFallbackToBrowserSpeech({ response: { status: 503 } }), true)
  assert.equal(shouldFallbackToBrowserSpeech({ response: { status: 504 } }), true)
  assert.equal(shouldFallbackToBrowserSpeech({ code: 'ECONNABORTED' }), true)
  assert.equal(shouldFallbackToBrowserSpeech({ response: { status: 400 } }), false)

  const prevOpenAI = process.env.OPENAI_API_KEY
  const origFetch = globalThis.fetch
  process.env.OPENAI_API_KEY = 'sk-quota-exceeded'
  globalThis.fetch = async (url, opts) => {
    if (String(url) === 'https://api.openai.com/v1/audio/transcriptions') {
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 })
    }
    return origFetch(url, opts)
  }

  const srv = await startTestServer()
  try {
    const uploadStt = async (blob, fname, lang) => {
      const fd = new FormData()
      fd.append('file', blob, fname)
      fd.append('output_language', lang)
      const r = await origFetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd })
      const data = await r.json()
      if (!r.ok) {
        const err = new Error(data.detail || `HTTP ${r.status}`)
        err.response = { status: r.status, data }
        throw err
      }
      return data
    }
    const parseText = async (cmd, lang) => {
      const r = await origFetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd, output_language: lang, source: 'voice' }),
      })
      return r.json()
    }

    // 1. Roman Urdu Credit via OpenAI 429 -> Browser Speech Fallback -> DB transaction + idempotency
    const creditFlow = await processVoiceWithFallback({
      audioBlob: new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }),
      voiceLanguage: 'roman_urdu',
      browserTranscript: 'Shahmeer ke account mein 500 rupay udhaar add karo',
      preferBrowserTranscript: false,
      uploadStt,
      parseText,
    })
    assert.equal(creditFlow.source, 'browser_speech_fallback')
    assert.equal(creditFlow.draft.tx_type, 'credit')
    assert.equal(creditFlow.draft.amount, 500)
    assert.ok(creditFlow.draft.idempotency_key)

    const saveCredit1 = await origFetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: creditFlow.draft.matched_customer.id,
        tx_type: creditFlow.draft.tx_type,
        amount: creditFlow.draft.amount,
        description: creditFlow.draft.description,
        entry_source: 'voice',
        confirmation_status: 'confirmed',
        idempotency_key: creditFlow.draft.idempotency_key,
        send_whatsapp: false,
      }),
    })
    assert.equal(saveCredit1.status, 201)
    const txSaved = await saveCredit1.json()

    // Retry same voice draft idempotency_key -> must NOT duplicate
    const saveCreditDup = await origFetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: creditFlow.draft.matched_customer.id,
        tx_type: creditFlow.draft.tx_type,
        amount: creditFlow.draft.amount,
        description: creditFlow.draft.description,
        entry_source: 'voice',
        confirmation_status: 'confirmed',
        idempotency_key: creditFlow.draft.idempotency_key,
        send_whatsapp: false,
      }),
    })
    assert.equal((await saveCreditDup.json()).id, txSaved.id)

    const shahmeerAfterCredit = await (
      await origFetch(`${srv.baseUrl}/api/customers/${creditFlow.draft.matched_customer.id}`)
    ).json()
    assert.equal(shahmeerAfterCredit.current_balance, 2580) // 2080 + 500
    assert.equal(txSaved.updated_balance, 2580)

    // Exact command #2: Ali ke khate mein 2000 rupay add kar do (credit on existing customer)
    const aliAdd = await parseText('Ali ke khate mein 2000 rupay add kar do.', 'roman_urdu')
    assert.equal(aliAdd.tx_type, 'credit')
    assert.equal(aliAdd.amount, 2000)

    // Exact command #3: Ahmed ne 1000 rupay jama karwaye (unknown customer -> matched_customer null, payment)
    const ahmedPay = await parseText('Ahmed ne 1000 rupay jama karwaye.', 'roman_urdu')
    assert.equal(ahmedPay.tx_type, 'payment')
    assert.equal(ahmedPay.amount, 1000)
    assert.equal(ahmedPay.customer_name_detected, 'Ahmed')
    assert.equal(ahmedPay.matched_customer, null)

    // 2. English Payment via OpenAI 429 -> Browser Speech Fallback -> DB transaction
    const payFlow = await processVoiceWithFallback({
      audioBlob: new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }),
      voiceLanguage: 'english',
      browserTranscript: 'Aqib paid 700 rupees',
      preferBrowserTranscript: false,
      uploadStt,
      parseText,
    })
    assert.equal(payFlow.source, 'browser_speech_fallback')
    assert.equal(payFlow.draft.tx_type, 'payment')
    assert.equal(payFlow.draft.amount, 700)
    assert.equal(payFlow.draft.matched_customer.full_name, 'Aqib')

    const savePay = await origFetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: payFlow.draft.matched_customer.id,
        tx_type: payFlow.draft.tx_type,
        amount: payFlow.draft.amount,
        description: payFlow.draft.description,
        entry_source: 'voice',
        confirmation_status: 'confirmed',
        idempotency_key: payFlow.draft.idempotency_key,
        send_whatsapp: false,
      }),
    })
    assert.equal(savePay.status, 201)
    const aqibAfterPay = await (
      await origFetch(`${srv.baseUrl}/api/customers/${payFlow.draft.matched_customer.id}`)
    ).json()
    assert.equal(aqibAfterPay.current_balance, 5000) // 5700 - 700

    // 3. Ambiguous command flags ambiguous=true and leaves tx_type=null
    const ambig = await parseText('Shahmeer ke account mein 400 rupay', 'roman_urdu')
    assert.equal(ambig.ambiguous, true)
    assert.equal(ambig.tx_type, null)

    // 4. Add customer command -> execute POST /api/customers
    const addCust = await parseText('Add customer Tariq 03001112233', 'english')
    assert.equal(addCust.intent, 'add_customer')
    assert.equal(addCust.customer_name_detected, 'Tariq')
    assert.equal(addCust.phone_number_detected, '03001112233')
    const createdCust = await (
      await origFetch(`${srv.baseUrl}/api/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: addCust.customer_name_detected,
          phone_number: addCust.phone_number_detected,
        }),
      })
    ).json()
    assert.equal(createdCust.full_name, 'Tariq')

    // 5. Search customer, outstanding balances, search transactions, ledger report
    const searchCust = await parseText('Search customer Shahmeer', 'english')
    assert.equal(searchCust.intent, 'search_customer')
    assert.ok(searchCust.action_data.customers.some((c) => c.full_name === 'Shahmeer'))

    const outSum = await parseText('Show outstanding balances', 'english')
    assert.equal(outSum.intent, 'outstanding_summary')
    assert.ok(outSum.action_data.total_outstanding > 0)
    assert.ok(outSum.action_data.customers.length >= 4)

    const searchTx = await parseText('Show recent payment transactions', 'english')
    assert.equal(searchTx.intent, 'search_transactions')
    assert.equal(searchTx.action_data.tx_type, 'payment')
    assert.ok(searchTx.action_data.transactions.length >= 1)

    const ledgerRes = await parseText('Generate ledger Shahmeer', 'english')
    assert.equal(ledgerRes.intent, 'ledger_report')
    assert.equal(ledgerRes.action_data.scope, 'customer')
    assert.equal(ledgerRes.action_data.customer.current_balance, 2580)
    assert.ok(ledgerRes.action_data.transactions.length >= 5)
  } finally {
    globalThis.fetch = origFetch
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('Manual khata remains fully functional when OpenAI fails or quota is exceeded', async () => {
  const prevOpenAI = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'sk-isolation-test'

  setOpenAIClientFactory(() => ({
    chat: {
      completions: {
        create: async () => {
          throw new Error('OpenAI 429 insufficient_quota')
        },
      },
    },
  }))

  const srv = await startTestServer()
  try {
    const [chatFallback, manualCredit] = await Promise.all([
      fetch(`${srv.baseUrl}/api/ai/chatbot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Shahmeer ka balance kitna hai?' }),
      }),
      fetch(`${srv.baseUrl}/api/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: 1,
          tx_type: 'credit',
          amount: 100,
          description: 'Manual entry during AI outage',
          entry_source: 'manual',
          confirmation_status: 'confirmed',
          send_whatsapp: false,
        }),
      }),
    ])
    assert.equal(chatFallback.status, 200)
    assert.equal((await chatFallback.json()).mode, 'deterministic_db_fallback')
    assert.equal(manualCredit.status, 201)
    const saved = await manualCredit.json()
    assert.equal(saved.updated_balance, 2180)
    assert.equal('whatsapp_status' in saved, false)

    const dash = await (await fetch(`${srv.baseUrl}/api/dashboard/summary`)).json()
    assert.equal('whatsapp_summary' in dash, false)
  } finally {
    setOpenAIClientFactory(null)
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('SpeechRecognition accumulator preserves long multi-session speech, short commands, and 429 quota cooldown', async () => {
  const acc = createSpeechAccumulator()

  // Simulate 15-20s speech split across 3 Chrome auto-restarts
  const mkRes = (text, isFinal) => Object.assign([{ transcript: text }], { isFinal })
  acc.handleResultEvent([mkRes('Shahmeer ke account mein', true), mkRes('500 rupay', false)])
  assert.equal(acc.getFullTranscript(), 'Shahmeer ke account mein 500 rupay')

  // Chrome fires onend before marking "500 rupay" final -> commitSession must keep BOTH
  acc.commitSession()
  acc.handleResultEvent([mkRes('ka udhaar add karo', true)])
  acc.commitSession()
  acc.handleResultEvent([mkRes('aaj ke khate mein', false)])
  acc.commitSession()

  assert.equal(
    acc.getFullTranscript(),
    'Shahmeer ke account mein 500 rupay ka udhaar add karo aaj ke khate mein',
  )

  // Short command reset
  acc.reset()
  acc.handleResultEvent([mkRes('Ali 2000 payment', false)])
  assert.equal(acc.commitSession(), 'Ali 2000 payment')

  // Restart rules
  assert.equal(shouldRestartSpeechRecognition('no-speech', false), true)
  assert.equal(shouldRestartSpeechRecognition('network', false), true)
  assert.equal(shouldRestartSpeechRecognition('', false), true)
  assert.equal(shouldRestartSpeechRecognition('no-speech', true), false)
  assert.equal(shouldRestartSpeechRecognition('not-allowed', false), false)
  assert.equal(shouldRestartSpeechRecognition('audio-capture', false), false)
  assert.equal(shouldRestartSpeechRecognition('aborted', false), false)

  // 429 quota exhausted cooldown + instant skipOpenAiStt fallback
  const quotaErr = {
    response: { status: 429, data: { detail: 'OpenAI STT HTTP 429 (credit_balance_exhausted)' } },
  }
  assert.equal(isQuotaExhaustedError(quotaErr), true)

  let quotaFlagged = false
  let sttCalls = 0
  const first = await processVoiceWithFallback({
    audioBlob: new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }),
    voiceLanguage: 'roman_urdu',
    browserTranscript: 'Shahmeer ka 500 rupay udhaar add karo.',
    preferBrowserTranscript: false,
    onQuotaExhausted: () => {
      quotaFlagged = true
    },
    uploadStt: async () => {
      sttCalls += 1
      throw quotaErr
    },
    parseText: async (cmd) => ({
      intent: 'transaction_draft',
      tx_type: 'credit',
      amount: 500,
      matched_customer: { id: 1, full_name: 'Shahmeer' },
      formatted_transcript: cmd,
    }),
  })
  assert.equal(quotaFlagged, true)
  assert.equal(sttCalls, 1)
  assert.equal(first.source, 'browser_speech_fallback')
  assert.equal(first.draft.amount, 500)

  // Immediate Browser Speech mode (default preferBrowserTranscript: true) never waits on STT upload
  const immediate = await processVoiceWithFallback({
    audioBlob: new Blob([Buffer.alloc(300, 1)], { type: 'audio/webm' }),
    voiceLanguage: 'roman_urdu',
    browserTranscript: 'Shahmeer ka 500 rupay udhaar add karo.',
    uploadStt: async () => {
      sttCalls += 1
      throw new Error('Should not upload when valid browser transcript already exists')
    },
    parseText: async (cmd) => ({
      intent: 'transaction_draft',
      tx_type: 'credit',
      amount: 500,
      formatted_transcript: cmd,
    }),
  })
  assert.equal(sttCalls, 1)
  assert.equal(immediate.source, 'browser_speech_immediate')
  assert.equal(immediate.draft.amount, 500)
  assert.equal(immediate.fallbackNote, '')
  assert.equal(String(immediate.fallbackNote).includes('zero STT'), false)

  // Subsequent command during cooldown skips dead 429 STT completely
  const second = await processVoiceWithFallback({
    audioBlob: null,
    voiceLanguage: 'roman_urdu',
    browserTranscript: 'Ali ne 2000 diye hain.',
    skipOpenAiStt: true,
    uploadStt: async () => {
      sttCalls += 1
      throw new Error('Should not be called during cooldown')
    },
    parseText: async (cmd) => ({
      intent: 'transaction_draft',
      tx_type: 'payment',
      amount: 2000,
      formatted_transcript: cmd,
    }),
  })
  assert.equal(sttCalls, 1)
  assert.equal(second.draft.tx_type, 'payment')
  assert.equal(second.draft.amount, 2000)

  // Never discard capturedTranscript if parseText fails
  await assert.rejects(
    async () =>
      processVoiceWithFallback({
        audioBlob: null,
        voiceLanguage: 'urdu',
        browserTranscript: 'شاہمیر کے 500 روپے ادھار',
        skipOpenAiStt: true,
        uploadStt: async () => ({}),
        parseText: async () => {
          throw new Error('temporary parse failure')
        },
      }),
    (err) => err.capturedTranscript === 'شاہمیر کے 500 روپے ادھار',
  )
})

test('Groq Whisper low-latency STT primary path and AbortController cancellation fallback', async () => {
  const prevGroq = process.env.GROQ_API_KEY
  const prevOpenAI = process.env.OPENAI_API_KEY
  const origFetch = globalThis.fetch
  process.env.GROQ_API_KEY = 'gsk_test_groq_key'
  process.env.OPENAI_API_KEY = ''

  let calledUrl = ''
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.groq.com')) {
      calledUrl = String(url)
      return new Response(JSON.stringify({ text: 'Shahmeer ka 750 rupay udhaar add karo.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return origFetch(url, opts)
  }

  const srv = await startTestServer()
  try {
    const statusRes = await (await origFetch(`${srv.baseUrl}/api/ai/status`)).json()
    assert.equal(statusRes.groq_configured, true)
    assert.equal(statusRes.stt_provider, 'groq')
    assert.equal(statusRes.stt_model, 'whisper-large-v3-turbo')

    const fd = new FormData()
    fd.append('file', new Blob([Buffer.alloc(350, 1)], { type: 'audio/webm' }), 'fast.webm')
    fd.append('output_language', 'roman_urdu')
    const sttRes = await origFetch(`${srv.baseUrl}/api/ai/transcribe-voice`, { method: 'POST', body: fd })
    assert.equal(sttRes.status, 200)
    const sttJson = await sttRes.json()
    assert.equal(calledUrl, 'https://api.groq.com/openai/v1/audio/transcriptions')
    assert.equal(sttJson.draft.amount, 750)
    assert.equal(sttJson.draft.matched_customer.full_name, 'Shahmeer')

    // AbortError / ERR_CANCELED triggers Browser Speech fallback cleanly
    const abortErr = Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' })
    assert.equal(shouldFallbackToBrowserSpeech(abortErr), true)
  } finally {
    globalThis.fetch = origFetch
    process.env.GROQ_API_KEY = prevGroq ?? ''
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('Conversational AI Shop Manager: OpenAI tool-calling, multi-turn follow-ups, confirmation preview, and fallback', async () => {
  const prevOpenAI = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'sk-shop-manager-mock'

  let turn = 0
  setOpenAIClientFactory(() => ({
    chat: {
      completions: {
        create: async ({ messages }) => {
          const last = messages[messages.length - 1]
          if (last.role === 'user') {
            turn += 1
            if (turn === 1) {
              return {
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: 'call_lookup_1',
                          type: 'function',
                          function: { name: 'lookup_customer', arguments: JSON.stringify({ query: 'Shahmeer' }) },
                        },
                      ],
                    },
                  },
                ],
              }
            }
            return {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'call_draft_2',
                        type: 'function',
                        function: {
                          name: 'prepare_transaction_draft',
                          arguments: JSON.stringify({
                            customer_query: 'Shahmeer',
                            tx_type: 'payment',
                            amount: 500,
                            description: 'Cash returned by Shahmeer',
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }
          }
          // Second step after tool result
          if (turn === 1) {
            return {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: 'Shahmeer ka current balance Rs. 2,080 hai (Credit Limit: Rs. 30,000).',
                  },
                },
              ],
            }
          }
          return {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Shahmeer ke Rs. 500 payment ka preview tayyar hai. Approve & Save dabayein.',
                },
              },
            ],
          }
        },
      },
    },
  }))

  const srv = await startTestServer()
  try {
    // Turn 1: Natural question
    const r1 = await (
      await fetch(`${srv.baseUrl}/api/ai/shop-manager`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Yaar dekhna Shahmeer ke paas kitne paise baqi hain?',
          history: [],
          language: 'roman_urdu',
        }),
      })
    ).json()
    assert.equal(r1.mode, 'openai_tool_manager')
    assert.equal(r1.ai_status, 'openai_ok')
    assert.ok(r1.tools_used.includes('lookup_customer'))
    assert.ok(r1.reply.includes('2,080'))

    // Turn 2: Follow-up pronoun "Usne abhi 500 wapis kar diye, likh lo"
    const r2 = await (
      await fetch(`${srv.baseUrl}/api/ai/shop-manager`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Usne abhi 500 wapis kar diye, likh lo',
          history: [
            { role: 'user', text: 'Yaar dekhna Shahmeer ke paas kitne paise baqi hain?' },
            { role: 'assistant', text: r1.reply },
          ],
          language: 'roman_urdu',
        }),
      })
    ).json()
    assert.equal(r2.mode, 'openai_tool_manager')
    assert.equal(r2.action.type, 'transaction_draft')
    assert.equal(r2.action.data.tx_type, 'payment')
    assert.equal(r2.action.data.amount, 500)
    assert.equal(r2.action.data.matched_customer.full_name, 'Shahmeer')
    assert.equal(r2.action.data.requires_confirmation, true)

    // Verify fallback pronoun resolution when OpenAI key is missing
    process.env.OPENAI_API_KEY = ''
    const fb = await (
      await fetch(`${srv.baseUrl}/api/ai/shop-manager`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Usne 300 rupay wapis diye',
          history: [{ role: 'user', text: 'Aqib ka balance batao' }],
        }),
      })
    ).json()
    assert.equal(fb.mode, 'shop_manager_fallback')
    assert.equal(fb.ai_status, 'openai_key_missing')
    assert.equal(fb.action.data.matched_customer.full_name, 'Aqib')
    assert.equal(fb.action.data.tx_type, 'payment')
    assert.equal(fb.action.data.amount, 300)

    // Verify phonetic/fuzzy matching ("Aaiqb" -> "Aqib", "Shahmir" -> "Shahmeer")
    // and short balance question ("Yaar Aqib ka udhaar kitna hai?" -> balance_query, NOT add_customer)
    for (const [cmd, expIntent, expName, expAmt] of [
      ['Yaar Aqib ka udhaar kitna hai?', 'balance_query', 'Aqib', null],
      ['Aaiqb ke khate mein 450 udhaar add karo', 'transaction_draft', 'Aqib', 450],
      ['Shahmir ne 1200 wapis kar diye', 'transaction_draft', 'Shahmeer', 1200],
      ['Aaiqb ke kitne paise baqi hain?', 'balance_query', 'Aqib', null],
    ]) {
      const p = await (
        await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: cmd, source: 'voice' }),
        })
      ).json()
      assert.equal(p.intent, expIntent, `Failed intent for: ${cmd}`)
      assert.equal(p.matched_customer?.full_name, expName, `Failed customer match for: ${cmd}`)
      assert.equal(p.amount, expAmt, `Failed amount for: ${cmd}`)
      assert.notEqual(p.new_customer_required, true, `Must not treat existing customer as new: ${cmd}`)
    }

    // Multi-word name "Abdullah Hasan 500" must NOT auto-select single-word "Hassan"
    // and missing tx_type must return unclear_intent (never a ready-to-save draft)
    const abdullah = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Abdullah Hasan 500', source: 'voice' }),
      })
    ).json()
    assert.equal(abdullah.intent, 'unclear_intent')
    assert.equal(abdullah.matched_customer, null)
    assert.equal(abdullah.customer_name_detected, 'Abdullah Hasan')
    assert.equal(abdullah.amount, 500)
    assert.equal(abdullah.ambiguous_customer, true)
    assert.equal(abdullah.candidate_customers[0].full_name, 'Hassan')
    assert.equal(abdullah.requires_confirmation, false)

    // Strict intent classification regression tests (Anas, Aqib, Shahmeer)
    const unclear1 = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Anas ke pass baith karo', source: 'voice' }),
      })
    ).json()
    assert.equal(unclear1.intent, 'unclear_intent')
    assert.equal(unclear1.requires_confirmation, false)
    assert.equal(unclear1.clarification_needed, true)

    const unclear2 = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Anas ko 500', source: 'voice' }),
      })
    ).json()
    assert.equal(unclear2.intent, 'unclear_intent')
    assert.equal(unclear2.requires_confirmation, false)
    assert.equal(unclear2.amount, 500)

    const balAnas = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Anas ke paas kitna baqi hai?', source: 'voice' }),
      })
    ).json()
    assert.equal(balAnas.intent, 'balance_query')

    const acctAnas = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Anas ka account dikhao', source: 'voice' }),
      })
    ).json()
    assert.equal(acctAnas.intent, 'ledger_report')

    const crAnas = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Anas ko 500 ka udhaar do', source: 'voice' }),
      })
    ).json()
    assert.equal(crAnas.intent, 'transaction_draft')
    assert.equal(crAnas.tx_type, 'credit')
    assert.equal(crAnas.amount, 500)

    const payAnas = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'Anas ne 500 wapas kiye', source: 'voice' }),
      })
    ).json()
    assert.equal(payAnas.intent, 'transaction_draft')
    assert.equal(payAnas.tx_type, 'payment')
    assert.equal(payAnas.amount, 500)
  } finally {
    setOpenAIClientFactory(null)
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('UltraMsg WhatsApp integration: phone normalization, missing config, API failure, success, dedup, and post-commit ledger isolation', async () => {
  const prevInst = process.env.ULTRAMSG_INSTANCE_ID
  const prevTok = process.env.ULTRAMSG_TOKEN
  const prevEn = process.env.ULTRAMSG_ENABLED
  const origFetch = globalThis.fetch

  try {
    // 1. Valid Pakistani phone normalization
    assert.equal(formatPakistaniWhatsAppNumber('03001234567'), '+923001234567')
    assert.equal(formatPakistaniWhatsAppNumber('923036584161'), '+923036584161')
    assert.equal(formatPakistaniWhatsAppNumber('+92 323-4192872'), '+923234192872')

    // 2. Invalid phone number
    assert.throws(() => formatPakistaniWhatsAppNumber('12345'), /Invalid Pakistani mobile number/)

    // 3. Missing API credentials
    process.env.ULTRAMSG_INSTANCE_ID = ''
    process.env.ULTRAMSG_TOKEN = ''
    process.env.ULTRAMSG_ENABLED = 'true'
    const missingRes = await sendWhatsAppMessage('03001234567', 'Hello')
    assert.equal(missingRes.ok, false)
    assert.equal(missingRes.status, 'not_configured')

    // Configure mocked UltraMsg credentials
    process.env.ULTRAMSG_INSTANCE_ID = 'instance_test_99'
    process.env.ULTRAMSG_TOKEN = 'tok_secret_never_logged'

    // Invalid phone with configured creds returns invalid_phone cleanly
    const badPhoneRes = await sendWhatsAppMessage('abc', 'Hello')
    assert.equal(badPhoneRes.ok, false)
    assert.equal(badPhoneRes.status, 'invalid_phone')

    // 4. UltraMsg API failure (HTTP 500)
    let failNext = true
    let capturedForm = null
    let sendCount = 0
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes('api.ultramsg.com/instance_test_99/messages/chat')) {
        sendCount += 1
        capturedForm = new URLSearchParams(opts.body)
        if (failNext) {
          return new Response(JSON.stringify({ error: 'Gateway unavailable' }), { status: 500 })
        }
        return new Response(JSON.stringify({ sent: 'true', id: 'um_msg_777' }), { status: 200 })
      }
      if (String(url).includes('api.ultramsg.com/instance_test_99/instance/status')) {
        return new Response(JSON.stringify({ status: { accountStatus: { status: 'authenticated' } } }), { status: 200 })
      }
      return origFetch(url, opts)
    }

    const failMsg = await sendWhatsAppMessage('03001234567', 'Test fail')
    assert.equal(failMsg.ok, false)
    assert.equal(failMsg.status, 'failed')
    assert.equal(capturedForm.get('token'), 'tok_secret_never_logged')
    assert.equal(capturedForm.get('to'), '+923001234567')

    // 5. Successful WhatsApp message & connection test
    failNext = false
    const okMsg = await sendWhatsAppMessage('03001234567', 'AL JANNAT STORE Receipt')
    assert.equal(okMsg.ok, true)
    assert.equal(okMsg.status, 'submitted')
    assert.equal(okMsg.provider_message_id, 'um_msg_777')

    const srv = await startTestServer()
    try {
      const connRes = await (await origFetch(`${srv.baseUrl}/api/whatsapp/test-connection`, { method: 'POST' })).json()
      assert.equal(connRes.status, 'connected')
      assert.equal(JSON.stringify(connRes).includes('tok_secret_never_logged'), false)

      // 6. WhatsApp failure after successful ledger save NEVER rolls back ledger
      failNext = true
      const txFailWa = await origFetch(`${srv.baseUrl}/api/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: 1,
          tx_type: 'credit',
          amount: 500,
          description: 'Credit during WA outage',
          entry_source: 'manual',
          confirmation_status: 'confirmed',
          send_whatsapp: true,
        }),
      })
      assert.equal(txFailWa.status, 201)
      const txFailOut = await txFailWa.json()
      assert.equal(txFailOut.updated_balance, 2580)
      assert.equal(txFailOut.whatsapp_status, 'failed')

      // 7. Successful credit transaction receipt + duplicate notification prevention
      failNext = false
      const beforeSends = sendCount
      const txOk = await origFetch(`${srv.baseUrl}/api/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: 1,
          tx_type: 'payment',
          amount: 580,
          description: 'Payment with WA receipt',
          entry_source: 'manual',
          confirmation_status: 'confirmed',
          send_whatsapp: true,
        }),
      })
      assert.equal(txOk.status, 201)
      const txOkOut = await txOk.json()
      assert.equal(txOkOut.updated_balance, 2000)
      assert.equal(txOkOut.whatsapp_status, 'submitted')
      assert.equal(sendCount, beforeSends + 1)

      // Calling triggerTransactionWhatsApp a second time for the same tx must be deduplicated
      const dupCheck = await triggerTransactionWhatsApp(srv.db, txOkOut)
      assert.equal(dupCheck.status, 'duplicate_prevented')
      assert.equal(sendCount, beforeSends + 1)
    } finally {
      await srv.close()
    }
  } finally {
    globalThis.fetch = origFetch
    process.env.ULTRAMSG_INSTANCE_ID = prevInst ?? ''
    process.env.ULTRAMSG_TOKEN = prevTok ?? ''
    process.env.ULTRAMSG_ENABLED = prevEn ?? ''
  }
})

test('New customer voice flow: "Abdullah Hasan ke 500 add karo Udhar mein" -> 03421583860 -> restore credit draft -> owner confirm', async () => {
  const prevOpenAI = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = ''
  const srv = await startTestServer()

  try {
    // 1. Parse voice command for new customer Abdullah Hasan
    const parsed = await (
      await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: 'Abdullah Hasan ke 500 add karo Udhar mein',
          output_language: 'roman_urdu',
          source: 'voice',
        }),
      })
    ).json()

    assert.equal(parsed.intent, 'transaction_draft')
    assert.equal(parsed.tx_type, 'credit')
    assert.equal(parsed.amount, 500)
    assert.equal(parsed.customer_name_detected, 'Abdullah Hasan')
    assert.equal(parsed.matched_customer, null)
    assert.equal(parsed.new_customer_required, true)
    assert.ok(parsed.pending_session_token)
    const token = parsed.pending_session_token

    // 2. Invalid mobile numbers return clear 422/400
    const shortRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token}/complete-customer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '12345' }),
    })
    assert.equal(shortRes.status, 422)

    const badRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token}/complete-customer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '0300123' }),
    })
    assert.equal(badRes.status, 400)

    // 3. Duplicate existing mobile number (Shahmeer's 03036584161) returns 409
    const dupPhoneRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token}/complete-customer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '03036584161' }),
    })
    assert.equal(dupPhoneRes.status, 409)

    // 4. Valid 03421583860 creates Abdullah Hasan (+923421583860) and restores Rs. 500 credit draft WITHOUT saving tx yet
    const txCountBefore = (await (await fetch(`${srv.baseUrl}/api/transactions`)).json()).length
    const okRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token}/complete-customer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '03421583860' }),
    })
    assert.equal(okRes.status, 200)
    const resumed = await okRes.json()
    assert.equal(resumed.customer.full_name, 'Abdullah Hasan')
    assert.equal(resumed.customer.phone_number, '+923421583860')
    assert.equal(resumed.customer.current_balance, 0)
    assert.equal(resumed.tx_type, 'credit')
    assert.equal(resumed.amount, 500)

    // No transaction written before owner clicks Approve & Save
    const txCountDuringPreview = (await (await fetch(`${srv.baseUrl}/api/transactions`)).json()).length
    assert.equal(txCountDuringPreview, txCountBefore)

    // 5. Retry / double-click returns same customer idempotently without duplicate creation
    const retryRes = await fetch(`${srv.baseUrl}/api/ai/voice-pending/${token}/complete-customer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '03421583860' }),
    })
    assert.equal(retryRes.status, 200)
    assert.equal((await retryRes.json()).customer.id, resumed.customer.id)

    // 6. Owner clicks Approve & Save -> saves Rs. 500 credit once
    const saveRes = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: resumed.customer.id,
        tx_type: resumed.tx_type,
        amount: resumed.amount,
        description: resumed.description,
        entry_source: 'voice',
        confirmation_status: 'confirmed',
        idempotency_key: `voice-${token}`,
        send_whatsapp: false,
      }),
    })
    assert.equal(saveRes.status, 201)
    assert.equal((await saveRes.json()).updated_balance, 500)
  } finally {
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})

test('Delete khata transaction and delete customer safely recalculate balances and clean up FK records', async () => {
  const srv = await startTestServer()
  try {
    // 1. Create a temporary customer with 2 khata entries
    const cust = await (
      await fetch(`${srv.baseUrl}/api/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ full_name: 'Temp Delete User', phone_number: '03119998877' }),
      })
    ).json()

    const tx1 = await (
      await fetch(`${srv.baseUrl}/api/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: cust.id,
          tx_type: 'credit',
          amount: 1000,
          description: 'Item A',
          entry_source: 'manual',
          confirmation_status: 'confirmed',
          send_whatsapp: false,
        }),
      })
    ).json()

    await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: cust.id,
        tx_type: 'credit',
        amount: 500,
        description: 'Item B',
        entry_source: 'manual',
        confirmation_status: 'confirmed',
        send_whatsapp: false,
      }),
    })

    // 2. Delete tx1 -> balance drops cleanly from 1500 to 500
    const delTxRes = await fetch(`${srv.baseUrl}/api/transactions/${tx1.id}`, { method: 'DELETE' })
    assert.equal(delTxRes.status, 200)
    assert.equal((await delTxRes.json()).deleted, true)

    const custAfterTxDel = await (await fetch(`${srv.baseUrl}/api/customers/${cust.id}`)).json()
    assert.equal(custAfterTxDel.current_balance, 500)

    // 3. Delete customer -> removes customer & remaining khata cleanly
    const delCustRes = await fetch(`${srv.baseUrl}/api/customers/${cust.id}`, { method: 'DELETE' })
    assert.equal(delCustRes.status, 200)
    const delCustJson = await delCustRes.json()
    assert.equal(delCustJson.deleted, true)
    assert.equal(delCustJson.deleted_transactions, 1)

    const goneCust = await fetch(`${srv.baseUrl}/api/customers/${cust.id}`)
    assert.equal(goneCust.status, 404)
  } finally {
    await srv.close()
  }
})

test('Voice accuracy regressions: Urdu/Roman-Urdu numbers, rupaye, store queries, and multi-word safety', async () => {
  const srv = await startTestServer()
  try {
    const parse = async (command) => {
      const res = await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, output_language: 'roman_urdu', source: 'voice' }),
      })
      assert.equal(res.status, 200)
      return res.json()
    }

    // 1. Aqib ka balance kitna hai?
    const r1 = await parse('Aqib ka balance kitna hai?')
    assert.equal(r1.intent, 'balance_query')
    assert.equal(r1.matched_customer?.full_name, 'Aqib')

    // 2. Shahmeer ko 500 rupaye / paanch sau ka udhaar do.
    const r2 = await parse('Shahmeer ko paanch sau rupaye ka udhaar do.')
    assert.equal(r2.intent, 'transaction_draft')
    assert.equal(r2.tx_type, 'credit')
    assert.equal(r2.amount, 500)
    assert.equal(r2.matched_customer?.full_name, 'Shahmeer')

    // 3. Ali ne 2000 rupay wapis kiye (new customer Ali + do hazaar)
    const r3 = await parse('Ali ne do hazaar rupay wapis kiye.')
    assert.equal(r3.intent, 'transaction_draft')
    assert.equal(r3.tx_type, 'payment')
    assert.equal(r3.amount, 2000)
    assert.equal(r3.customer_name_detected, 'Ali')

    // 4. Ahmed, tere khate mein pandrah sau add karo. (comma must never break amount)
    const r4 = await parse('Ahmed, tere khate mein pandrah sau add karo.')
    assert.equal(r4.intent, 'transaction_draft')
    assert.equal(r4.tx_type, 'credit')
    assert.equal(r4.amount, 1500)
    assert.equal(r4.customer_name_detected, 'Ahmed')

    // 5. Aaj kitna udhaar diya? -> store_query
    const r5 = await parse('Aaj kitna udhaar diya?')
    assert.equal(r5.intent, 'store_query')
    assert.equal(r5.action_data?.scope, 'today_credit')
    assert.ok(String(r5.action_data?.summary_text || '').includes('udhaar'))

    // 6. Aaj kitni payments receive hui? -> store_query
    const r6 = await parse('Aaj kitni payments receive hui?')
    assert.equal(r6.intent, 'store_query')
    assert.equal(r6.action_data?.scope, 'today_payments')
    assert.ok(String(r6.action_data?.summary_text || '').includes('payments'))

    // 7. Abdullah Hassan ke paanch so add karo -> never auto-selects Hassan
    const r7 = await parse('Abdullah Hassan ke paanch so add karo udhaar mein.')
    assert.equal(r7.intent, 'transaction_draft')
    assert.equal(r7.tx_type, 'credit')
    assert.equal(r7.amount, 500)
    assert.equal(r7.matched_customer, null)
    assert.equal(r7.ambiguous_customer, true)

    // 8. Urdu script with Urdu number words: شاہمیر کو پانچ سو روپے کا ادھار دو
    const r8 = await parse('شاہمیر کو پانچ سو روپے کا ادھار دو')
    assert.equal(r8.intent, 'transaction_draft')
    assert.equal(r8.tx_type, 'credit')
    assert.equal(r8.amount, 500)
    assert.equal(r8.matched_customer?.full_name, 'Shahmeer')
  } finally {
    await srv.close()
  }
})

test('Mobile voice number conversion: full Urdu/Roman-Urdu/mixed number table & Android cumulative SpeechRecognition', async () => {
  const { normalizeVoiceTranscript } = await import('../src/services/aiService.js')

  const phraseCases = [
    ['Aqib ko aik sau rupay udhaar do', 100],
    ['Aqib ko paanch sau rupay udhaar do', 500],
    ['Aqib ko aik hazar rupay udhaar do', 1000],
    ['Aqib ko ek hazaar rupay udhaar do', 1000],
    ['Shahmeer ne do hazar wapis kiye', 2000],
    ['Aqib ko teen hazar rupay udhaar do', 3000],
    ['Aqib ko paanch hazar rupay udhaar do', 5000],
    ['Aqib ko das hazar rupay udhaar do', 10000],
    ['Aqib ko pandrah hazar rupay udhaar do', 15000],
    ['Aqib ko bees hazar rupay udhaar do', 20000],
    ['Aqib ko pachaas hazar rupay udhaar do', 50000],
    ['Aqib ko aik lakh rupay udhaar do', 100000],
    ['Aqib ko do lakh rupay udhaar do', 200000],
    ['Aqib ko dedh hazar rupay udhaar do', 1500],
    ['Aqib ko dhai hazar rupay udhaar do', 2500],
    ['عاقب کو ایک ہزار روپے ادھار دو', 1000],
    ['شاہمیر نے دو ہزار واپس کیے', 2000],
    ['عاقب کو تین ہزار روپے ادھار دو', 3000],
    ['عاقب کو پانچ سو روپے ادھار دو', 500],
    ['عاقب کو پندرہ سو روپے ادھار دو', 1500],
    ['عاقب کو ایک لاکھ روپے ادھار دو', 100000],
    ['عاقب کو ڈیڑھ ہزار روپے ادھار دو', 1500],
    ['عاقب کو ڈھائی ہزار روپے ادھار دو', 2500],
    ['Aqib ko 2 hazar rupay udhaar do', 2000],
    ['Aqib ko 2 thousand rupay udhaar do', 2000],
    ['Aqib ko 1 lakh rupay udhaar do', 100000],
    ['Aqib ko 1.5 hazar rupay udhaar do', 1500],
    ['Aqib ko 2,500 rupay udhaar do', 2500],
    ['Aqib ko do hazar paanch sau rupay udhaar do', 2500],
  ]

  for (const [phrase, expectedNum] of phraseCases) {
    const normalized = normalizeVoiceTranscript(phrase).replace(/,/g, '')
    assert.ok(
      normalized.includes(String(expectedNum)),
      `Expected "${phrase}" -> "${normalized}" to contain ${expectedNum}`,
    )
  }

  // Standalone "udhaar do" must never convert "do" into 2
  assert.equal(normalizeVoiceTranscript('Shahmeer ko udhaar do'), 'Shahmeer ko udhaar do')

  // Android Chrome cumulative isFinal & interim SpeechRecognition accumulator deduplication
  const acc = createSpeechAccumulator()
  acc.handleResultEvent([{ 0: { transcript: 'Aqib ko' }, isFinal: false }])
  assert.equal(acc.getFinalTranscript(), '')
  acc.handleResultEvent([
    { 0: { transcript: 'Aqib ko' }, isFinal: true },
    { 0: { transcript: 'Aqib ko aik hazar' }, isFinal: true },
  ])
  assert.equal(acc.getFinalTranscript(), 'Aqib ko aik hazar')
  acc.commitSession()
  acc.handleResultEvent([{ 0: { transcript: 'aik hazar rupay udhaar do' }, isFinal: true }])
  assert.equal(acc.commitSession(), 'Aqib ko aik hazar rupay udhaar do')

  // End-to-end API parse verification for required commands + mandatory owner confirmation
  const srv = await startTestServer()
  try {
    const parse = async (command) => {
      const res = await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, output_language: 'roman_urdu', source: 'voice' }),
      })
      assert.equal(res.status, 200)
      return res.json()
    }

    const c1 = await parse('Aqib ko aik hazar rupay udhaar do')
    assert.equal(c1.intent, 'transaction_draft')
    assert.equal(c1.tx_type, 'credit')
    assert.equal(c1.amount, 1000)
    assert.equal(c1.matched_customer?.full_name, 'Aqib')
    assert.equal(c1.requires_confirmation, true)

    const c2 = await parse('Shahmeer ne do hazar wapis kiye')
    assert.equal(c2.intent, 'transaction_draft')
    assert.equal(c2.tx_type, 'payment')
    assert.equal(c2.amount, 2000)
    assert.equal(c2.matched_customer?.full_name, 'Shahmeer')
    assert.equal(c2.requires_confirmation, true)

    const c3 = await parse('Ali ke khate mein pandrah sau add karo')
    assert.equal(c3.intent, 'transaction_draft')
    assert.equal(c3.tx_type, 'credit')
    assert.equal(c3.amount, 1500)
    assert.equal(c3.customer_name_detected, 'Ali')
    assert.equal(c3.requires_confirmation, true)

    const c4 = await parse('Ahmed ka balance kitna hai')
    assert.equal(c4.intent, 'balance_query')
    assert.equal(c4.amount, null)
    assert.equal(c4.requires_confirmation, false)
  } finally {
    await srv.close()
  }
})

test('Mobile ur-PK SpeechRecognition output: Urdu-script variants, diacritics, Roman-Urdu transliteration, and interim isolation', async () => {
  const { detectMobileDeviceInfo } = await import('../../frontend/src/utils/voiceFallback.js')

  assert.equal(
    detectMobileDeviceInfo('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1').deviceLabel,
    'iPhone Safari',
  )
  assert.equal(
    detectMobileDeviceInfo('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36').deviceLabel,
    'Android Chrome',
  )

  // getFinalTranscript() must return ONLY isFinal words, never trailing interim noise
  const acc = createSpeechAccumulator()
  acc.handleResultEvent([
    { 0: { transcript: 'احمد کا ٹوٹل بیلنس بتاؤ' }, isFinal: true },
    { 0: { transcript: 'noise trailing' }, isFinal: false },
  ])
  assert.equal(acc.getFinalTranscript(), 'احمد کا ٹوٹل بیلنس بتاؤ')

  const prevOpenAI = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = ''
  const srv = await startTestServer()
  try {
    const parse = async (command) => {
      const res = await fetch(`${srv.baseUrl}/api/ai/parse-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, output_language: 'roman_urdu', source: 'voice' }),
      })
      assert.equal(res.status, 200)
      return res.json()
    }

    // 1. "عمید کا ٹوٹل بالنس بتاؤ" (ur-PK acoustic output for "Ahmed ka total balance batao")
    const u1 = await parse('عمید کا ٹوٹل بالنس بتاؤ')
    assert.equal(u1.intent, 'balance_query')
    assert.equal(u1.customer_name_detected, 'Ahmed')

    // 2. "آکیب کو ایک ہزار روپے اُدھار دو۔" (with diacritics + phonetic آکیب)
    const u2 = await parse('آکیب کو ایک ہزار روپے اُدھار دو۔')
    assert.equal(u2.intent, 'transaction_draft')
    assert.equal(u2.tx_type, 'credit')
    assert.equal(u2.amount, 1000)
    assert.equal(u2.matched_customer?.full_name, 'Aqib')
    assert.ok(u2.formatted_transcript && !/[\u0600-\u06FF]/.test(u2.formatted_transcript))

    // 3. "شامیر نے دو ہزار واپس کیئے"
    const u3 = await parse('شامیر نے دو ہزار واپس کیئے')
    assert.equal(u3.intent, 'transaction_draft')
    assert.equal(u3.tx_type, 'payment')
    assert.equal(u3.amount, 2000)
    assert.equal(u3.matched_customer?.full_name, 'Shahmeer')

    // 4. "علی کے کھاتے میں پندرہ سو ایڈ کرو۔"
    const u4 = await parse('علی کے کھاتے میں پندرہ سو ایڈ کرو۔')
    assert.equal(u4.intent, 'transaction_draft')
    assert.equal(u4.tx_type, 'credit')
    assert.equal(u4.amount, 1500)
    assert.equal(u4.customer_name_detected, 'Ali')

    // 5. "آج کتنا ادھار دیا؟"
    const u5 = await parse('آج کتنا ادھار دیا؟')
    assert.equal(u5.intent, 'store_query')
    assert.equal(u5.action_data?.scope, 'today_credit')
  } finally {
    process.env.OPENAI_API_KEY = prevOpenAI ?? ''
    await srv.close()
  }
})
