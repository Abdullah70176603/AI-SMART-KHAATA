import fs from 'node:fs'
import path from 'node:path'
import { BACKEND_DIR, ROOT_DIR, loadRootEnv } from './src/config.js'
import { getPool } from './src/db.js'
import { createAppServer } from './src/app.js'

function sanitizeError(err) {
  return String(err?.message || err || 'Unknown error').replace(
    /postgres(?:ql)?(?:\+psycopg)?:\/\/\S+/gi,
    'postgresql://[REDACTED]',
  )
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

function resolvePostgresUrl() {
  loadRootEnv()
  const candidates = [
    process.env.TEST_DATABASE_URL,
    process.env.DATABASE_URL,
    readEnvValue(path.join(ROOT_DIR, '.env'), 'TEST_DATABASE_URL'),
    readEnvValue(path.join(ROOT_DIR, '.env'), 'DATABASE_URL'),
    readEnvValue(path.join(BACKEND_DIR, '.env'), 'TEST_DATABASE_URL'),
    readEnvValue(path.join(BACKEND_DIR, '.env'), 'DATABASE_URL'),
  ]
  let sawSqlite = false
  for (const raw of candidates) {
    const val = String(raw || '').trim()
    if (!val) continue
    if (val.startsWith('sqlite:')) {
      sawSqlite = true
      continue
    }
    if (
      val.startsWith('postgres://') ||
      val.startsWith('postgresql://') ||
      val.startsWith('postgresql+psycopg://')
    ) {
      return { url: val, sawSqlite }
    }
  }
  return { url: '', sawSqlite }
}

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
      ? 'DATABASE_URL in .env currently uses sqlite and TEST_DATABASE_URL is not set.'
      : 'No PostgreSQL URL found in environment or local .env.'
    console.error(
      `PostgreSQL credentials unavailable (${reason})\n` +
        'Update DATABASE_URL (or add TEST_DATABASE_URL) in your local .env, or set $env:TEST_DATABASE_URL in PowerShell.',
    )
    process.exitCode = 2
    return
  }

  let pool
  try {
    pool = getPool(rawUrl)
  } catch (err) {
    console.error(`PostgreSQL URL configuration error: ${sanitizeError(err)}`)
    process.exitCode = 2
    return
  }

  const client = await pool.connect()
  try {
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

    console.log('=== Read-Only Render PostgreSQL Connection Verified ===')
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

    // Read-only Node.js HTTP API smoke test using the same READ ONLY client
    const readOnlyDb = {
      query: (text, params = []) => client.query(text, params),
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
        '/api/ml/analytics?allow_demo_models=false',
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
              : ep === '/api/ml/analytics?allow_demo_models=false'
                ? `${data.customer_assessments?.length ?? 0} assessments, segmentation=${data.segmentation?.status}`
                : 'OK'
        console.log(`  GET ${ep.padEnd(42)} -> ${resp.status} (${detail})`)
      }
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }

    await client.query('COMMIT')
    if (missingTables > 0 || totalRecords !== 167) {
      process.exitCode = 1
    }
  } catch (err) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // Ignore rollback errors
    }
    console.error(`Read-only PostgreSQL verification failed: ${sanitizeError(err)}`)
    process.exitCode = 1
  } finally {
    client.release()
    await pool.end()
  }
}

main()
