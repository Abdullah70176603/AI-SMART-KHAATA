import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const BACKEND_DIR = path.resolve(__dirname, '..')
export const ROOT_DIR = path.resolve(BACKEND_DIR, '..')
const ENV_FILE = path.join(ROOT_DIR, '.env')

let envLoaded = false

export function loadRootEnv() {
  if (envLoaded) return
  envLoaded = true
  if (!fs.existsSync(ENV_FILE)) return
  const raw = fs.readFileSync(ENV_FILE, 'utf8')
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx <= 0) continue
    const key = trimmed.slice(0, eqIdx).trim()
    let val = trimmed.slice(eqIdx + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (!(key in process.env) || !String(process.env[key] || '').trim()) {
      process.env[key] = val
    }
  }
}

export function getSettings() {
  loadRootEnv()
  const ULTRAMSG_INSTANCE_ID = (process.env.ULTRAMSG_INSTANCE_ID || '').trim()
  const ULTRAMSG_TOKEN = (process.env.ULTRAMSG_TOKEN || '').trim()
  const ULTRAMSG_BASE_URL = (process.env.ULTRAMSG_BASE_URL || 'https://api.ultramsg.com').trim()
  const ULTRAMSG_WEBHOOK_SECRET = (process.env.ULTRAMSG_WEBHOOK_SECRET || '').trim()

  const OPENAI_API_KEY = (process.env.OPENAI_API_KEY || '').trim()
  const OPENAI_TEXT_MODEL = (process.env.OPENAI_TEXT_MODEL || 'gpt-4o-mini').trim()
  const OPENAI_VISION_MODEL = (process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini').trim()
  const OPENAI_STT_MODEL = (process.env.OPENAI_STT_MODEL || 'gpt-4o-mini-transcribe').trim()

  const DATABASE_URL = (process.env.DATABASE_URL || '').trim()
  const APP_TIMEZONE = (process.env.APP_TIMEZONE || 'Asia/Karachi').trim()
  const defaultCors = process.env.VERCEL
    ? ''
    : 'http://localhost:5173,http://127.0.0.1:5173'
  const CORS_ORIGINS = (process.env.CORS_ORIGINS || defaultCors).trim()
  const CRON_SECRET = (process.env.CRON_SECRET || '').trim()
  const PORT = Number(process.env.PORT || 8000)

  const corsSet = new Set(CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean))
  for (const hostKey of ['VERCEL_URL', 'VERCEL_BRANCH_URL', 'VERCEL_PROJECT_PRODUCTION_URL']) {
    const h = (process.env[hostKey] || '').trim()
    if (h) corsSet.add(h.startsWith('http') ? h : `https://${h}`)
  }

  return {
    ULTRAMSG_INSTANCE_ID,
    ULTRAMSG_TOKEN,
    ULTRAMSG_BASE_URL,
    ULTRAMSG_WEBHOOK_SECRET,
    OPENAI_API_KEY,
    OPENAI_TEXT_MODEL,
    OPENAI_VISION_MODEL,
    OPENAI_STT_MODEL,
    DATABASE_URL,
    APP_TIMEZONE,
    CORS_ORIGINS,
    CRON_SECRET,
    PORT,
    cors_origin_list: [...corsSet],
    ultramsg_configured: Boolean(ULTRAMSG_INSTANCE_ID && ULTRAMSG_TOKEN),
    openai_configured: Boolean(OPENAI_API_KEY),
  }
}

/** Current date/time parts in Asia/Karachi (or configured APP_TIMEZONE). */
export function nowKarachiParts(dateInput = new Date()) {
  const tz = getSettings().APP_TIMEZONE || 'Asia/Karachi'
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
  const parts = Object.fromEntries(fmt.formatToParts(dateInput).map((p) => [p.type, p.value]))
  const hour = parts.hour === '24' ? '00' : parts.hour
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`
  const timeStr = `${hour}:${parts.minute}:${parts.second}`
  const timestamp = new Date(`${dateStr}T${timeStr}Z`)
  return {
    dateStr,
    timeStr,
    yearMonth: `${parts.year}-${parts.month}`,
    dayOfMonth: Number(parts.day),
    hourNum: Number(hour),
    minuteNum: Number(parts.minute),
    timestamp,
  }
}

/** Format JS Date or ISO string consistently for JSON responses. */
export function toIsoLocal(val) {
  if (!val) return null
  if (val instanceof Date) return val.toISOString()
  return String(val)
}

export function toDateString(val) {
  if (!val) return null
  if (val instanceof Date) return val.toISOString().slice(0, 10)
  return String(val).slice(0, 10)
}
