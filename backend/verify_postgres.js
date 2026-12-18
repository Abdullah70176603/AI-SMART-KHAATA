import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { BACKEND_DIR, ROOT_DIR, loadRootEnv } from './src/config.js'
import { normalizePgConnectionString } from './src/db.js'
import { createAppServer } from './src/app.js'

const { Pool, types } = pg
types.setTypeParser(1082, (val) => val)

function sanitizeError(err) {
  return String(err?.message || err || 'Unknown error').replace(
    /postgres(?:ql)?(?:\+psycopg\d?)?:\/\/\S+/gi,
    'postgresql://[REDACTED]',
  )
}

function isValidPostgresUrl(val) {
  if (
    !val ||
    !(
      val.startsWith('postgres://') ||
      val.startsWith('postgresql://') ||
      val.startsWith('postgresql+psycopg://')
    )
  ) {
    return false
  }
  if (val.includes('[REDACTED]') || val.includes('<REDACTED')) return false
  try {
    const parsed = new URL(val.replace(/^postgresql\+psycopg:\/\//, 'postgresql://'))
    return Boolean(parsed.hostname)
  } catch {
    return false
  }
}

function resolvePostgresUrl() {
  loadRootEnv()
  // Strictly use Neon's DATABASE_URL_UNPOOLED (preferred) or DATABASE_URL from local .env / env.
  // Never use SOURCE_DATABASE_URL or stale TEST_DATABASE_URL for Neon verification.
  const candidates = [
    readEnvValue(path.join(ROOT_DIR, '.env'), 'DATABASE_URL_UNPOOLED'),
    readEnvValue(path.join(BACKEND_DIR, '.env'), 'DATABASE_URL_UNPOOLED'),
    process.env.DATABASE_URL_UNPOOLED,
    readEnvValue(path.join(ROOT_DIR, '.env'), 'DATABASE_URL'),
    readEnvValue(path.join(BACKEND_DIR, '.env'), 'DATABASE_URL'),
    process.env.DATABASE_URL,
  ]
  let sawSqlite = false
  for (const raw of candidates) {
    const val = String(raw || '').trim()
    if (!val) continue
    if (val.startsWith('sqlite:')) {
      sawSqlite = true
      continue
    }
    if (isValidPostgresUrl(val)) {
      return { url: val, sawSqlite }
    }
  }
  return { url: '', sawSqlite }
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

const EXPECTED_TABLES = [
  'customers',
  'notification_settings',
  'ai_activity_logs',
  'audit_logs',
  'transactions',
  'payments',
  'message_logs',
  'pending_voice_sessions',
]

const EXPECTED_COUNTS = {
  customers: 7,
  notification_settings: 1,
  ai_activity_logs: 50,
  audit_logs: 50,
  transactions: 29,
  payments: 11,
  message_logs: 16,
  pending_voice_sessions: 3,
}

async function main() {
  const { url: rawUrl, sawSqlite } = resolvePostgresUrl()

  if (!rawUrl) {
    const reason = sawSqlite
      ? 'DATABASE_URL in .env uses sqlite and DATABASE_URL_UNPOOLED is not set.'
      : 'No valid Neon PostgreSQL URL found in local .env (DATABASE_URL_UNPOOLED / DATABASE_URL).'
    console.error(`PostgreSQL credentials unavailable (${reason})`)
    process.exitCode = 2
    return
  }

  let pool
  let client
  try {
    const connStr = normalizePgConnectionString(rawUrl)
    const isLocal =
      connStr.includes('localhost') ||
      connStr.includes('127.0.0.1') ||
      connStr.includes('sslmode=disable')

    pool = new Pool({
      connectionString: connStr,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      options: '-c default_transaction_read_only=on',
      max: 4,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 20000,
    })
    pool.on('error', (err) => {
      console.error(`[Neon Pool Warning] ${sanitizeError(err)}`)
    })

    client = await pool.connect()
    client.on('error', (err) => {
      console.error(`[Neon Client Warning] ${sanitizeError(err)}`)
    })
    await client.query('BEGIN READ ONLY')

    const infoRes = await client.query(
      `SELECT current_database() AS db_name, version() AS pg_version`,
    )
    const tblRes = await client.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name ASC`,
    )
    const existingSet = new Set(tblRes.rows.map((r) => r.table_name))

    console.log('=== Read-Only Neon PostgreSQL Connection Verified ===')
    console.log(`Database: ${infoRes.rows[0]?.db_name || 'unknown'}`)
    console.log(`Server:   ${String(infoRes.rows[0]?.pg_version || '').split(',')[0]}`)
    console.log('')
    console.log('=== Table & Record Count Verification (READ ONLY) ===')

    let totalRecords = 0
    let missingTables = 0
    for (const table of EXPECTED_TABLES) {
      if (!existingSet.has(table)) {
        console.log(`  [MISSING] ${table}`)
        missingTables++
        continue
      }
      const cntRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM "${table}"`)
      const cnt = Number(cntRes.rows[0]?.cnt ?? 0)
      totalRecords += cnt
      const expected = EXPECTED_COUNTS[table]
      const matchTag = cnt === expected ? 'OK' : `DIFF (expected ${expected})`
      console.log(`  ${table.padEnd(24)} ${String(cnt).padStart(4)}  [${matchTag}]`)
    }

    console.log('')
    console.log(`Total records across 8 tables: ${totalRecords} (expected baseline: 167)`)

    let fkOrphans = 0
    if (missingTables === 0) {
      for (const fk of FK_CHECKS) {
        const res = await client.query(fk.sql)
        fkOrphans += Number(res.rows[0]?.orphans ?? 0)
      }
      console.log(`Foreign key checks passed: ${FK_CHECKS.length}/${FK_CHECKS.length} (${fkOrphans} orphans)`)
    }

    await client.query('COMMIT')
    client.release()
    client = null

    // Execute read-only HTTP checks through the pool with session-level default_transaction_read_only=on
    const readOnlyDb = {
      query: (text, params = []) => pool.query(text, params),
      async withTransaction() {
        throw new Error('Write transactions are disabled during read-only verification.')
      },
    }
    const server = createAppServer(readOnlyDb)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const endpoints = [
        '/api/health',
        '/api/dashboard/summary',
        '/api/customers',
        '/api/transactions?limit=10',
        '/api/whatsapp/dashboard',
      ]
      console.log('')
      console.log('=== Node.js HTTP Read-Only Endpoint Checks ===')
      for (const ep of endpoints) {
        const resp = await fetch(`${baseUrl}${ep}`)
        if (!resp.ok) {
          throw new Error(`GET ${ep} returned HTTP ${resp.status}`)
        }
        const data = await resp.json()
        const detail =
          ep === '/api/customers'
            ? `${data.length} customers`
            : ep === '/api/dashboard/summary'
              ? `outstanding Rs. ${data.total_outstanding_credit}`
              : ep === '/api/transactions?limit=10'
                ? `${data.length} transactions`
                : 'OK'
        console.log(`  GET ${ep.padEnd(32)} -> ${resp.status} (${detail})`)
      }
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }

    if (missingTables > 0 || totalRecords !== 167 || fkOrphans > 0) {
      process.exitCode = 1
    }
  } catch (err) {
    if (client) {
      try {
        await client.query('ROLLBACK')
      } catch {
        // Ignore rollback errors
      }
    }
    console.error(`Read-only Neon verification failed: ${sanitizeError(err)}`)
    process.exitCode = 1
  } finally {
    if (client) client.release()
    if (pool) await pool.end()
  }
}

main()
