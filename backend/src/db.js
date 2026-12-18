import pg from 'pg'
import { getSettings } from './config.js'

const { Pool, types } = pg

// Parse PostgreSQL DATE (OID 1082) as 'YYYY-MM-DD' string to avoid timezone shifting
types.setTypeParser(1082, (val) => val)

let _pool = globalThis.__aljannatPgPool || null

export function normalizePgConnectionString(rawUrl) {
  const url = (rawUrl || '').trim()
  if (!url) {
    throw new Error('DATABASE_URL is required for PostgreSQL connection.')
  }
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    return url
  }
  if (url.startsWith('postgresql+psycopg://')) {
    return 'postgresql://' + url.slice('postgresql+psycopg://'.length)
  }
  throw new Error('DATABASE_URL must be a PostgreSQL connection string (postgres:// or postgresql://).')
}

export function getPool(overrideUrl = null) {
  if (_pool && !overrideUrl) return _pool
  const rawUrl = overrideUrl || getSettings().DATABASE_URL
  const connStr = normalizePgConnectionString(rawUrl)
  const isLocal =
    connStr.includes('localhost') ||
    connStr.includes('127.0.0.1') ||
    connStr.includes('sslmode=disable')
  const isServerless = Boolean(process.env.VERCEL)

  const pool = new Pool({
    connectionString: connStr,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: isServerless ? 3 : 10,
    idleTimeoutMillis: isServerless ? 10000 : 30000,
    connectionTimeoutMillis: 15000,
  })
  pool.on('error', (err) => {
    const safeMsg = String(err?.message || err || 'Unknown pool error').replace(
      /postgres(?:ql)?(?:\+psycopg\d?)?:\/\/\S+/gi,
      'postgresql://[REDACTED]',
    )
    console.error('[PostgreSQL Pool Warning]', safeMsg)
  })
  if (!overrideUrl) {
    _pool = pool
    globalThis.__aljannatPgPool = pool
  }
  return pool
}

export function createDbAdapter(pool = getPool()) {
  return {
    query: (text, params = []) => pool.query(text, params),
    async withTransaction(fn) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const txClient = {
          query: (text, params = []) => client.query(text, params),
        }
        const result = await fn(txClient)
        await client.query('COMMIT')
        return result
      } catch (err) {
        try {
          await client.query('ROLLBACK')
        } catch {
          // Ignore rollback error
        }
        throw err
      } finally {
        client.release()
      }
    },
  }
}

const REQUIRED_TABLES = [
  'customers',
  'transactions',
  'payments',
  'message_logs',
  'notification_settings',
  'ai_activity_logs',
  'audit_logs',
  'pending_voice_sessions',
]

/**
 * Idempotently create missing tables only; NEVER drops, truncates, or alters existing tables/rows.
 * If all 8 tables already exist, performs zero DDL statements.
 */
export async function ensureSchema(db = createDbAdapter()) {
  const existingRes = await db.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
  )
  const existingSet = new Set(existingRes.rows.map((r) => r.table_name))
  if (REQUIRED_TABLES.every((t) => existingSet.has(t))) {
    return
  }
  await db.query(`
    CREATE TABLE IF NOT EXISTS customers (
      id SERIAL PRIMARY KEY,
      full_name VARCHAR(120) NOT NULL,
      phone_number VARCHAR(32) NOT NULL,
      whatsapp_number VARCHAR(32) NOT NULL,
      address VARCHAR(255),
      credit_limit NUMERIC(12, 2) NOT NULL DEFAULT 20000.00,
      whatsapp_consent BOOLEAN NOT NULL DEFAULT FALSE,
      reminder_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      is_demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ix_customers_full_name ON customers (full_name);
    CREATE INDEX IF NOT EXISTS ix_customers_phone_number ON customers (phone_number);

    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
      tx_type VARCHAR(20) NOT NULL,
      amount NUMERIC(12, 2) NOT NULL,
      description VARCHAR(500) NOT NULL DEFAULT '',
      tx_date DATE NOT NULL,
      tx_time VARCHAR(16) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      entry_source VARCHAR(20) NOT NULL DEFAULT 'manual',
      confirmation_status VARCHAR(20) NOT NULL DEFAULT 'confirmed',
      reference_tx_id INTEGER REFERENCES transactions(id),
      idempotency_key VARCHAR(120) UNIQUE,
      is_demo BOOLEAN NOT NULL DEFAULT FALSE
    );
    CREATE INDEX IF NOT EXISTS ix_transactions_customer_id ON transactions (customer_id);
    CREATE INDEX IF NOT EXISTS ix_transactions_tx_type ON transactions (tx_type);
    CREATE INDEX IF NOT EXISTS ix_transactions_tx_date ON transactions (tx_date);
    CREATE INDEX IF NOT EXISTS ix_transactions_confirmation_status ON transactions (confirmation_status);

    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
      transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
      amount NUMERIC(12, 2) NOT NULL,
      payment_method VARCHAR(40) NOT NULL DEFAULT 'cash',
      notes VARCHAR(255),
      is_demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ix_payments_customer_id ON payments (customer_id);

    CREATE TABLE IF NOT EXISTS message_logs (
      id SERIAL PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      channel VARCHAR(30) NOT NULL DEFAULT 'ultramsg',
      message_type VARCHAR(40) NOT NULL,
      recipient_phone VARCHAR(32) NOT NULL,
      message_body TEXT NOT NULL,
      provider_message_id VARCHAR(120),
      status VARCHAR(24) NOT NULL DEFAULT 'queued',
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      dedup_key VARCHAR(140),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ix_message_logs_customer_id ON message_logs (customer_id);
    CREATE INDEX IF NOT EXISTS ix_message_logs_message_type ON message_logs (message_type);
    CREATE INDEX IF NOT EXISTS ix_message_logs_provider_message_id ON message_logs (provider_message_id);
    CREATE INDEX IF NOT EXISTS ix_message_logs_status ON message_logs (status);
    CREATE INDEX IF NOT EXISTS ix_message_logs_dedup_key ON message_logs (dedup_key);

    CREATE TABLE IF NOT EXISTS notification_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      pause_all_automated BOOLEAN NOT NULL DEFAULT FALSE,
      monthly_reminder_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      monthly_reminder_day INTEGER NOT NULL DEFAULT 1,
      daily_reminder_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      rate_limit_seconds NUMERIC(5, 2) NOT NULL DEFAULT 1.50,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ai_activity_logs (
      id SERIAL PRIMARY KEY,
      feature VARCHAR(40) NOT NULL,
      input_summary TEXT NOT NULL,
      output_summary TEXT NOT NULL,
      model_used VARCHAR(80) NOT NULL DEFAULT 'none',
      status VARCHAR(24) NOT NULL DEFAULT 'success',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ix_ai_activity_logs_feature ON ai_activity_logs (feature);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      entity_type VARCHAR(40) NOT NULL,
      entity_id INTEGER,
      action VARCHAR(60) NOT NULL,
      actor VARCHAR(60) NOT NULL DEFAULT 'shopkeeper',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ix_audit_logs_entity_type ON audit_logs (entity_type);

    CREATE TABLE IF NOT EXISTS pending_voice_sessions (
      id SERIAL PRIMARY KEY,
      session_token VARCHAR(64) NOT NULL UNIQUE,
      transcript TEXT NOT NULL DEFAULT '',
      output_language VARCHAR(24) NOT NULL DEFAULT 'roman_urdu',
      customer_name VARCHAR(120) NOT NULL,
      tx_type VARCHAR(20) NOT NULL DEFAULT 'credit',
      amount NUMERIC(12, 2),
      description VARCHAR(500) NOT NULL DEFAULT '',
      status VARCHAR(30) NOT NULL DEFAULT 'awaiting_phone',
      created_customer_id INTEGER REFERENCES customers(id),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ix_pending_voice_sessions_status ON pending_voice_sessions (status);
  `)
}

export async function closePool() {
  if (_pool) {
    await _pool.end()
    _pool = null
  }
}
