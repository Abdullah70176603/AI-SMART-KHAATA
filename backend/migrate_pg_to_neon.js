/**
 * Safe Render PostgreSQL -> Neon PostgreSQL Migration Script
 *
 * - Reads source database using SOURCE_DATABASE_URL in strict READ ONLY mode.
 * - Writes to Neon using DATABASE_URL_UNPOOLED (direct connection).
 * - Never drops, truncates, or overwrites existing tables or rows.
 * - Aborts if any destination table already contains records.
 * - Default mode (no --execute): runs pre-migration checks ONLY without writing.
 * - Execution mode (--execute): transfers all 8 tables in a single transaction,
 *   resets sequences, and verifies counts, foreign keys, and sequences.
 * - Never prints or exposes database credentials or connection strings.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { BACKEND_DIR, ROOT_DIR, loadRootEnv } from './src/config.js'
import { ensureSchema, normalizePgConnectionString } from './src/db.js'

const { Pool, types } = pg

// Preserve exact DATE, TIMESTAMP, TIMESTAMPTZ, and NUMERIC string representations
types.setTypeParser(1082, (v) => v)
types.setTypeParser(1114, (v) => v)
types.setTypeParser(1184, (v) => v)
types.setTypeParser(1700, (v) => v)

export const TABLE_SPECS = [
  {
    name: 'customers',
    columns: [
      'id',
      'full_name',
      'phone_number',
      'whatsapp_number',
      'address',
      'credit_limit',
      'whatsapp_consent',
      'reminder_enabled',
      'is_demo',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'notification_settings',
    columns: [
      'id',
      'pause_all_automated',
      'monthly_reminder_enabled',
      'monthly_reminder_day',
      'daily_reminder_enabled',
      'rate_limit_seconds',
      'updated_at',
    ],
  },
  {
    name: 'ai_activity_logs',
    columns: ['id', 'feature', 'input_summary', 'output_summary', 'model_used', 'status', 'created_at'],
  },
  {
    name: 'audit_logs',
    columns: ['id', 'entity_type', 'entity_id', 'action', 'actor', 'details_json', 'created_at'],
  },
  {
    name: 'transactions',
    columns: [
      'id',
      'customer_id',
      'tx_type',
      'amount',
      'description',
      'tx_date',
      'tx_time',
      'created_at',
      'entry_source',
      'confirmation_status',
      'reference_tx_id',
      'idempotency_key',
      'is_demo',
    ],
  },
  {
    name: 'payments',
    columns: [
      'id',
      'customer_id',
      'transaction_id',
      'amount',
      'payment_method',
      'notes',
      'is_demo',
      'created_at',
    ],
  },
  {
    name: 'message_logs',
    columns: [
      'id',
      'customer_id',
      'transaction_id',
      'channel',
      'message_type',
      'recipient_phone',
      'message_body',
      'provider_message_id',
      'status',
      'error_message',
      'retry_count',
      'dedup_key',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'pending_voice_sessions',
    columns: [
      'id',
      'session_token',
      'transcript',
      'output_language',
      'customer_name',
      'tx_type',
      'amount',
      'description',
      'status',
      'created_customer_id',
      'created_at',
    ],
  },
]

const FK_CHECKS = [
  {
    label: 'transactions.customer_id -> customers.id',
    sql: `SELECT COUNT(*)::int AS orphans FROM transactions t LEFT JOIN customers c ON c.id = t.customer_id WHERE c.id IS NULL`,
  },
  {
    label: 'transactions.reference_tx_id -> transactions.id',
    sql: `SELECT COUNT(*)::int AS orphans FROM transactions t LEFT JOIN transactions p ON p.id = t.reference_tx_id WHERE t.reference_tx_id IS NOT NULL AND p.id IS NULL`,
  },
  {
    label: 'payments.customer_id -> customers.id',
    sql: `SELECT COUNT(*)::int AS orphans FROM payments p LEFT JOIN customers c ON c.id = p.customer_id WHERE c.id IS NULL`,
  },
  {
    label: 'payments.transaction_id -> transactions.id',
    sql: `SELECT COUNT(*)::int AS orphans FROM payments p LEFT JOIN transactions t ON t.id = p.transaction_id WHERE t.id IS NULL`,
  },
  {
    label: 'message_logs.customer_id -> customers.id',
    sql: `SELECT COUNT(*)::int AS orphans FROM message_logs m LEFT JOIN customers c ON c.id = m.customer_id WHERE c.id IS NULL`,
  },
  {
    label: 'message_logs.transaction_id -> transactions.id',
    sql: `SELECT COUNT(*)::int AS orphans FROM message_logs m LEFT JOIN transactions t ON t.id = m.transaction_id WHERE m.transaction_id IS NOT NULL AND t.id IS NULL`,
  },
  {
    label: 'pending_voice_sessions.created_customer_id -> customers.id',
    sql: `SELECT COUNT(*)::int AS orphans FROM pending_voice_sessions v LEFT JOIN customers c ON c.id = v.created_customer_id WHERE v.created_customer_id IS NOT NULL AND c.id IS NULL`,
  },
]

export function sanitizeError(err, knownSecrets = []) {
  let msg = String(err?.message || err || 'Unknown error')
  for (const s of knownSecrets) {
    if (s && s.length > 6) {
      msg = msg.split(s).join('[REDACTED_URL]')
    }
  }
  return msg.replace(/postgres(?:ql)?(?:\+psycopg\d?)?:\/\/\S+/gi, '[REDACTED_POSTGRES_URL]')
}

function readEnvValue(filePath, targetKey) {
  if (!fs.existsSync(filePath)) return ''
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx <= 0) continue
    const key = trimmed.slice(0, eqIdx).trim()
    if (key !== targetKey) continue
    let val = trimmed.slice(eqIdx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    return val.trim()
  }
  return ''
}

function resolveEnvVar(name) {
  loadRootEnv()
  return (
    String(process.env[name] || '').trim() ||
    readEnvValue(path.join(ROOT_DIR, '.env'), name) ||
    readEnvValue(path.join(BACKEND_DIR, '.env'), name)
  )
}

export function createDirectPool(connStr) {
  const normalized = normalizePgConnectionString(connStr)
  const isLocal =
    normalized.includes('localhost') ||
    normalized.includes('127.0.0.1') ||
    normalized.includes('sslmode=disable')
  return new Pool({
    connectionString: normalized,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 3,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 20000,
  })
}

/** Sort transactions so any parent row (referenced by reference_tx_id) inserts before children. */
export function topologicalSortTransactions(rows) {
  const byId = new Map(rows.map((r) => [Number(r.id), r]))
  const visited = new Set()
  const visiting = new Set()
  const ordered = []

  function visit(row) {
    const id = Number(row.id)
    if (visited.has(id)) return
    if (visiting.has(id)) {
      throw new Error(`Circular reference_tx_id detected involving transaction id=${id}.`)
    }
    visiting.add(id)
    if (row.reference_tx_id !== null && row.reference_tx_id !== undefined) {
      const parent = byId.get(Number(row.reference_tx_id))
      if (parent) visit(parent)
    }
    visiting.delete(id)
    visited.add(id)
    ordered.push(row)
  }

  const sortedById = [...rows].sort((a, b) => Number(a.id) - Number(b.id))
  for (const row of sortedById) visit(row)
  return ordered
}

async function inspectDatabaseReadOnly(pool, label) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN READ ONLY')
    const infoRes = await client.query(`SELECT current_database() AS db_name`)
    const tblRes = await client.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    )
    const existing = new Set(tblRes.rows.map((r) => r.table_name))
    const counts = {}
    let total = 0
    for (const spec of TABLE_SPECS) {
      if (!existing.has(spec.name)) {
        counts[spec.name] = null
        continue
      }
      const res = await client.query(`SELECT COUNT(*)::int AS cnt FROM "${spec.name}"`)
      const cnt = Number(res.rows[0]?.cnt ?? 0)
      counts[spec.name] = cnt
      total += cnt
    }
    const fkErrors = []
    if (TABLE_SPECS.every((s) => existing.has(s.name))) {
      for (const fk of FK_CHECKS) {
        const res = await client.query(fk.sql)
        const orphans = Number(res.rows[0]?.orphans ?? 0)
        if (orphans > 0) fkErrors.push(`${fk.label}: ${orphans} orphan(s)`)
      }
    }
    await client.query('COMMIT')
    return {
      label,
      dbName: infoRes.rows[0]?.db_name || 'unknown',
      existingCount: TABLE_SPECS.filter((s) => existing.has(s.name)).length,
      counts,
      total,
      fkErrors,
    }
  } catch (err) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // ignore
    }
    throw err
  } finally {
    client.release()
  }
}

async function extractSourceRows(sourcePool) {
  const client = await sourcePool.connect()
  const snapshot = {}
  try {
    await client.query('BEGIN READ ONLY')
    for (const spec of TABLE_SPECS) {
      const colsSql = spec.columns.map((c) => `"${c}"`).join(', ')
      const res = await client.query(`SELECT ${colsSql} FROM "${spec.name}" ORDER BY id ASC`)
      snapshot[spec.name] = spec.name === 'transactions' ? topologicalSortTransactions(res.rows) : res.rows
    }
    await client.query('COMMIT')
    return snapshot
  } catch (err) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // ignore
    }
    throw err
  } finally {
    client.release()
  }
}

async function run() {
  const executeMode = process.argv.includes('--execute')
  const rawSource = resolveEnvVar('SOURCE_DATABASE_URL')
  const rawTarget = resolveEnvVar('DATABASE_URL_UNPOOLED')

  if (!rawSource) {
    console.error(
      '[PRE-CHECK BLOCKED] SOURCE_DATABASE_URL (Render PostgreSQL) is not set in environment.\n' +
        'Set $env:SOURCE_DATABASE_URL in PowerShell (masked via Read-Host -AsSecureString) and re-run without --execute first.',
    )
    process.exitCode = 2
    return
  }
  if (!rawTarget) {
    console.error(
      '[PRE-CHECK BLOCKED] DATABASE_URL_UNPOOLED (Neon direct URL) is not set in .env or environment.',
    )
    process.exitCode = 2
    return
  }
  if (rawSource === rawTarget) {
    console.error('[PRE-CHECK ABORTED] SOURCE_DATABASE_URL and DATABASE_URL_UNPOOLED must not point to the same database.')
    process.exitCode = 2
    return
  }

  let sourcePool
  let targetPool
  const secrets = [rawSource, rawTarget]

  try {
    sourcePool = createDirectPool(rawSource)
    targetPool = createDirectPool(rawTarget)

    console.log('=== Step 1: Pre-Migration Checks (Read-Only) ===')
    const sourceInfo = await inspectDatabaseReadOnly(sourcePool, 'Source (Render PostgreSQL)')
    const targetInfo = await inspectDatabaseReadOnly(targetPool, 'Target (Neon Unpooled)')

    console.log(`Source DB: ${sourceInfo.dbName} | Tables found: ${sourceInfo.existingCount}/8 | Total rows: ${sourceInfo.total}`)
    console.log(`Target DB: ${targetInfo.dbName} | Tables found: ${targetInfo.existingCount}/8 | Total rows: ${targetInfo.total}`)
    console.log('')
    console.log('Table Breakdown (Source -> Target Current):')
    for (const spec of TABLE_SPECS) {
      const sVal = sourceInfo.counts[spec.name] === null ? 'MISSING' : String(sourceInfo.counts[spec.name])
      const tVal = targetInfo.counts[spec.name] === null ? 'NOT CREATED' : String(targetInfo.counts[spec.name])
      console.log(`  ${spec.name.padEnd(24)} source=${sVal.padStart(4)}   target=${tVal}`)
    }

    const missingSource = TABLE_SPECS.filter((s) => sourceInfo.counts[s.name] === null).map((s) => s.name)
    if (missingSource.length > 0) {
      throw new Error(`Source database is missing required tables: ${missingSource.join(', ')}`)
    }
    if (sourceInfo.fkErrors.length > 0) {
      throw new Error(`Source foreign key integrity errors found: ${sourceInfo.fkErrors.join('; ')}`)
    }

    const conflictingTarget = TABLE_SPECS.filter((s) => (targetInfo.counts[s.name] ?? 0) > 0).map(
      (s) => `${s.name} (${targetInfo.counts[s.name]} rows)`,
    )
    if (conflictingTarget.length > 0) {
      throw new Error(
        `Destination Neon database already contains records in: ${conflictingTarget.join(', ')}. Aborting to avoid overwriting existing data.`,
      )
    }

    console.log('')
    console.log('[PRE-CHECK PASSED] Source FK checks clean (0 orphans) and Neon destination has 0 conflicting records.')

    if (!executeMode) {
      console.log('')
      console.log('Dry-run only: zero changes written to Neon. Re-run with `--execute` to perform the transfer.')
      return
    }

    console.log('')
    console.log('=== Step 2: Reading Source Data (Read-Only) ===')
    const snapshot = await extractSourceRows(sourcePool)

    console.log('=== Step 3: Ensuring Neon Schema (Non-Destructive) ===')
    await ensureSchema({ query: (text, params = []) => targetPool.query(text, params) })

    console.log('=== Step 4: Writing Data to Neon (Single Atomic Transaction) ===')
    const targetClient = await targetPool.connect()
    try {
      await targetClient.query('BEGIN')

      // Re-verify inside write transaction that target tables remain completely empty
      for (const spec of TABLE_SPECS) {
        const chk = await targetClient.query(`SELECT COUNT(*)::int AS cnt FROM "${spec.name}"`)
        if (Number(chk.rows[0]?.cnt ?? 0) > 0) {
          throw new Error(`Target table "${spec.name}" became non-empty; aborting and rolling back.`)
        }
      }

      for (const spec of TABLE_SPECS) {
        const rows = snapshot[spec.name]
        if (rows.length === 0) continue
        const colsSql = spec.columns.map((c) => `"${c}"`).join(', ')
        const placeholders = spec.columns.map((_, idx) => `$${idx + 1}`).join(', ')
        const insertSql = `INSERT INTO "${spec.name}" (${colsSql}) VALUES (${placeholders})`
        for (const row of rows) {
          const values = spec.columns.map((c) => (row[c] === undefined ? null : row[c]))
          await targetClient.query(insertSql, values)
        }
      }

      console.log('=== Step 5: Resetting Sequences & Verifying Counts / Foreign Keys ===')
      const sequenceReport = []
      for (const spec of TABLE_SPECS) {
        const seqRes = await targetClient.query(
          `SELECT pg_get_serial_sequence($1, 'id') AS seq_name`,
          [`public.${spec.name}`],
        )
        const seqName = seqRes.rows[0]?.seq_name
        if (seqName) {
          const maxRes = await targetClient.query(`SELECT COALESCE(MAX(id), 0)::bigint AS max_id FROM "${spec.name}"`)
          const maxId = Number(maxRes.rows[0]?.max_id ?? 0)
          const setValTarget = maxId > 0 ? maxId : 1
          const isCalled = maxId > 0
          await targetClient.query(`SELECT setval($1, $2, $3)`, [seqName, setValTarget, isCalled])
          sequenceReport.push(`${spec.name}: seq=${setValTarget} (called=${isCalled})`)
        }
      }

      let targetTotal = 0
      for (const spec of TABLE_SPECS) {
        const cntRes = await targetClient.query(`SELECT COUNT(*)::int AS cnt FROM "${spec.name}"`)
        const targetCount = Number(cntRes.rows[0]?.cnt ?? 0)
        const sourceCount = snapshot[spec.name].length
        if (targetCount !== sourceCount) {
          throw new Error(`Count mismatch on "${spec.name}": source=${sourceCount}, target=${targetCount}`)
        }
        targetTotal += targetCount
        console.log(`  [VERIFIED] ${spec.name.padEnd(24)} ${String(targetCount).padStart(4)} / ${sourceCount}`)
      }

      for (const fk of FK_CHECKS) {
        const fkRes = await targetClient.query(fk.sql)
        const orphans = Number(fkRes.rows[0]?.orphans ?? 0)
        if (orphans > 0) {
          throw new Error(`Target FK integrity violation on ${fk.label}: ${orphans} orphan(s)`)
        }
      }

      await targetClient.query('COMMIT')
      console.log('')
      console.log(`Migration committed successfully! Total verified records in Neon: ${targetTotal}`)
      console.log(`Foreign key checks passed: ${FK_CHECKS.length}/${FK_CHECKS.length} (0 orphans)`)
      console.log(`Sequences synchronized: ${sequenceReport.join(', ')}`)
    } catch (err) {
      try {
        await targetClient.query('ROLLBACK')
      } catch {
        // ignore
      }
      throw err
    } finally {
      targetClient.release()
    }
  } catch (err) {
    console.error(`[MIGRATION FAILED] ${sanitizeError(err, secrets)}`)
    process.exitCode = 1
  } finally {
    if (sourcePool) await sourcePool.end()
    if (targetPool) await targetPool.end()
  }
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isCli) {
  run()
}
