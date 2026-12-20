import crypto from 'node:crypto'
import OpenAI, { toFile } from 'openai'
import { getSettings, nowKarachiParts, toDateString } from '../config.js'
import { HttpError } from '../http/router.js'
import {
  computeCustomerTotals,
  getDashboardMetrics,
  logAudit,
  normalizePakistaniPhone,
  serializeCustomer,
  serializeTransaction,
} from './ledgerService.js'

let _cachedClient = null
let _cachedKey = ''

export function defaultOpenAIClientFactory(apiKey) {
  if (_cachedClient && _cachedKey === apiKey) return _cachedClient
  _cachedKey = apiKey
  // Use Node's native fetch with zero implicit retries so Vercel serverless never hangs past 30s
  _cachedClient = new OpenAI({
    apiKey,
    timeout: 12000,
    maxRetries: 0,
    fetch: globalThis.fetch,
  })
  return _cachedClient
}

let _clientFactory = defaultOpenAIClientFactory

/** Allows unit tests to inject a mock OpenAI client cleanly. */
export function setOpenAIClientFactory(fn) {
  _clientFactory = fn || defaultOpenAIClientFactory
}

function getClient(apiKey) {
  return _clientFactory(apiKey)
}

const URDU_NAME_ALIASES = {
  'شاہ میر': 'shahmeer',
  'شاہمیر': 'shahmeer',
  'شامیر': 'shahmeer',
  'شہیر': 'shahmeer',
  'عاقب': 'aqib',
  'آقب': 'aqib',
  'آکیب': 'aqib',
  'عقیب': 'aqib',
  'عمار': 'ammar',
  'حسن': 'hassan',
  'صالح': 'saleh',
  'علی': 'ali',
  'احمد': 'ahmed',
  'عمید': 'ahmed',
  'احماد': 'ahmed',
  'انس': 'anas',
  'عبداللہ حسن': 'abdullah hasan',
  'عبداللہ': 'abdullah',
  'शाहमीर': 'shahmeer',
  'शामीर': 'shahmeer',
  'आली': 'ali',
  'अली': 'ali',
  'आकिब': 'aqib',
  'अहमद': 'ahmed',
  'हसन': 'hassan',
  'अम्मार': 'ammar',
  'सालेह': 'saleh',
  'अनस': 'anas',
}

const SPOKEN_NUMBER_WORDS = {
  aik: 1, ek: 1, ik: 1, one: 1, 'ایک': 1, 'एक': 1,
  do: 2, two: 2, 'دو': 2, 'दो': 2,
  teen: 3, tin: 3, three: 3, 'تین': 3, 'तीन': 3,
  chaar: 4, char: 4, four: 4, 'چار': 4, 'चार': 4,
  paanch: 5, panch: 5, five: 5, 'پانچ': 5, 'पाँच': 5, 'पांच': 5,
  chhe: 6, che: 6, chay: 6, six: 6, 'چھ': 6, 'छह': 6,
  saat: 7, sat: 7, seven: 7, 'سات': 7, 'सात': 7,
  aath: 8, ath: 8, eight: 8, 'آٹھ': 8, 'आठ': 8,
  nau: 9, no: 9, nine: 9, 'نو': 9, 'नौ': 9,
  das: 10, ten: 10, 'دس': 10, 'दस': 10,
  gyarah: 11, gyara: 11, eleven: 11, 'گیارہ': 11,
  barah: 12, bara: 12, twelve: 12, 'بارہ': 12,
  terah: 13, tera: 13, thirteen: 13, 'تیرہ': 13,
  chaudah: 14, chauda: 14, fourteen: 14, 'چودہ': 14,
  pandrah: 15, pandra: 15, fifteen: 15, 'پندرہ': 15, 'पंद्रह': 15, 'पन्द्रह': 15,
  solah: 16, sola: 16, sixteen: 16, 'سولہ': 16,
  satrah: 17, satra: 17, seventeen: 17, 'سترہ': 17,
  atharah: 18, athara: 18, eighteen: 18, 'اٹھارہ': 18,
  unnis: 19, unees: 19, nineteen: 19, 'انیس': 19,
  bees: 20, bis: 20, twenty: 20, 'بیس': 20, 'बीस': 20,
  pachees: 25, pachis: 25, 'پچیس': 25,
  tees: 30, tis: 30, thirty: 30, 'تیس': 30,
  chalis: 40, chaalis: 40, forty: 40, 'چالیس': 40,
  pachaas: 50, pachas: 50, fifty: 50, 'پچاس': 50, 'पचास': 50,
  saath: 60, sath: 60, sixty: 60, 'ساٹھ': 60,
  sattar: 70, seventy: 70, 'ستر': 70,
  assi: 80, eighty: 80, 'اسی': 80,
  nabbe: 90, ninety: 90, 'نوے': 90,
}

const FRACTION_MODIFIERS = {
  dedh: 1.5, daidh: 1.5, derh: 1.5, der: 1.5, deer: 1.5, 'ڈیڑھ': 1.5, 'डेढ़': 1.5,
  dhai: 2.5, 'ڈھائی': 2.5, 'ढाई': 2.5,
}

const SCALE_WORDS = {
  sau: 100, so: 100, hundred: 100, 'سو': 100, 'सौ': 100,
  hazar: 1000, hazaar: 1000, thousand: 1000, 'ہزار': 1000, 'हजार': 1000,
  lakh: 100000, lac: 100000, laakh: 100000, 'لاکھ': 100000, 'लाख': 100000,
}

const NUM_KEYS_PATTERN = Object.keys(SPOKEN_NUMBER_WORDS).map(escapeRegex).join('|')
const FRAC_KEYS_PATTERN = Object.keys(FRACTION_MODIFIERS).map(escapeRegex).join('|')
const SCALE_KEYS_PATTERN = Object.keys(SCALE_WORDS).map(escapeRegex).join('|')

// Matches fractional phrases ("dedh hazar", "dhai lakh") and numeric/word + scale ("aik hazar", "2 hazar", "1.5 hazar", "1 lakh")
const SPOKEN_AMOUNT_REGEX = new RegExp(
  `(?:^|\\s)(?:((?:${FRAC_KEYS_PATTERN}))\\s+(${SCALE_KEYS_PATTERN})|(?:(\\d+(?:\\.\\d+)?)|(${NUM_KEYS_PATTERN}))\\s+(${SCALE_KEYS_PATTERN}))(?=$|[\\s,.!?؛۔])`,
  'gi',
)

const WORD_NUMBER_REPLACEMENTS = [
  [/उधार/g, ' udhaar '],
  [/रुपये|रुपए/g, ' rupay '],
  [/वापस/g, ' wapis '],
  [/जमा/g, ' jama '],
  [/बैलेंस/g, ' balance '],
  [/खाते|खाता/g, ' khate '],
  [/आज/g, ' aaj '],
  [/कितना/g, ' kitna '],
  [/किए|किया/g, ' kiye '],
]

export function normalizeVoiceTranscript(text) {
  let out = normalizeDigits(String(text || ''))
  for (const [pattern, replacement] of WORD_NUMBER_REPLACEMENTS) {
    out = out.replace(pattern, replacement)
  }

  // Convert fractional + numeric/word + scale phrases into exact numbers
  out = out.replace(SPOKEN_AMOUNT_REGEX, (fullMatch, fracWord, fracScale, digitVal, numWord, unitScale) => {
    const leadingSpace = /^\s/.test(fullMatch) ? ' ' : ''
    if (fracWord && fracScale) {
      const mult = FRACTION_MODIFIERS[fracWord.toLowerCase()] ?? FRACTION_MODIFIERS[fracWord]
      const scale = SCALE_WORDS[fracScale.toLowerCase()] ?? SCALE_WORDS[fracScale]
      if (mult && scale) return `${leadingSpace}${Math.round(mult * scale)}`
    }
    const base =
      digitVal !== undefined
        ? Number(digitVal)
        : (SPOKEN_NUMBER_WORDS[String(numWord || '').toLowerCase()] ?? SPOKEN_NUMBER_WORDS[numWord])
    const scale = SCALE_WORDS[String(unitScale || '').toLowerCase()] ?? SCALE_WORDS[unitScale]
    if (Number.isFinite(base) && scale) {
      return `${leadingSpace}${Math.round(base * scale)}`
    }
    return fullMatch
  })

  // Combine descending compound scales (e.g. "2000 500" -> "2500", "100000 20000" -> "120000")
  let prev
  do {
    prev = out
    out = out.replace(/\b(\d{4,7})\s+(\d{2,5})\b/g, (m, a, b) => {
      const n1 = Number(a)
      const n2 = Number(b)
      if (n1 >= 1000 && n2 > 0 && n2 < n1 && n1 % 1000 === 0 && n2 < 1000) {
        return String(n1 + n2)
      }
      if (n1 >= 100000 && n2 > 0 && n2 < 100000 && n1 % 100000 === 0) {
        return String(n1 + n2)
      }
      return m
    })
  } while (out !== prev)

  out = out
    .replace(/\b(wapas|waapis|vapas)\b/gi, 'wapis')
    .replace(/\b(udar|udhar)\b/gi, 'udhaar')
    .replace(/\b(kehte|kata)\s+(mein|me)\b/gi, 'khate $2')
    .replace(/\s+/g, ' ')
    .trim()
  return out
}

const URDU_TO_ROMAN_PHRASES = [
  ['پانچ سو', 'paanch sau'],
  ['پندرہ سو', 'pandrah sau'],
  ['ایک ہزار', 'aik hazar'],
  ['دو ہزار', 'do hazar'],
  ['تین ہزار', 'teen hazar'],
  ['ڈیڑھ ہزار', 'dedh hazar'],
  ['ڈھائی ہزار', 'dhai hazar'],
  ['ایک لاکھ', 'aik lakh'],
  ['روپے', 'rupay'],
  ['ادھار', 'udhaar'],
  ['کھاتے میں', 'khate mein'],
  ['کھاتہ', 'khata'],
  ['ایڈ کرو', 'add karo'],
  ['ایڈ کر دو', 'add kar do'],
  ['واپس کیے', 'wapis kiye'],
  ['واپس کیئے', 'wapis kiye'],
  ['واپس', 'wapis'],
  ['جمع کروائے', 'jama karwaye'],
  ['جمع', 'jama'],
  ['بیلنس', 'balance'],
  ['بالنس', 'balance'],
  ['ٹوٹل', 'total'],
  ['کتنا ہے', 'kitna hai'],
  ['کتنا', 'kitna'],
  ['کتنی', 'kitni'],
  ['بتاؤ', 'batao'],
  ['آج', 'aaj'],
  ['دیا', 'diya'],
  ['دیے', 'diye'],
  ['پیمنٹ', 'payment'],
  ['موصول ہوئی', 'receive hui'],
  ['کا', 'ka'],
  ['کے', 'ke'],
  ['کی', 'ki'],
  ['کو', 'ko'],
  ['نے', 'ne'],
  ['دو', 'do'],
  ['۔', '.'],
  ['؟', '?'],
  ['،', ','],
]

export function transliterateUrduToRoman(text) {
  let out = String(text || '').replace(/[\u064B-\u065F\u0670]/g, '')
  for (const [urdu, roman] of Object.entries(URDU_NAME_ALIASES)) {
    if (out.includes(urdu)) {
      const titled = roman
        .split(' ')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ')
      out = out.split(urdu).join(titled)
    }
  }
  for (const [urdu, roman] of URDU_TO_ROMAN_PHRASES) {
    if (out.includes(urdu)) {
      out = out.split(urdu).join(roman)
    }
  }
  return normalizeVoiceTranscript(out)
}

let openAiQuotaState = { exhausted: false, code: null, updatedAt: 0 }

export function markOpenAiQuotaExhausted(exhausted, code = null) {
  openAiQuotaState = {
    exhausted: Boolean(exhausted),
    code: exhausted ? code || 'credit_balance_exhausted' : null,
    updatedAt: Date.now(),
  }
}

export function getOpenAiQuotaState() {
  return { ...openAiQuotaState }
}

function normalizeDigits(text) {
  return String(text || '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function logAi(db, feature, inputSummary, outputSummary, modelUsed, status = 'success') {
  const { timestamp } = nowKarachiParts()
  await db.query(
    `INSERT INTO ai_activity_logs (feature, input_summary, output_summary, model_used, status, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      feature,
      String(inputSummary || '').slice(0, 1000),
      String(outputSummary || '').slice(0, 2000),
      modelUsed || 'none',
      status,
      timestamp,
    ],
  )
}

const FILLER_AND_COMMAND_WORDS = new Set([
  'yaar', 'yar', 'bhai', 'janu', 'jan', 'zara', 'please', 'pls', 'plz', 'sir', 'ok', 'okay',
  'acha', 'achha', 'hello', 'hi', 'salam', 'assalam', 'alaikum', 'suno', 'dekhna', 'dekho',
  'add', 'new', 'create', 'search', 'find', 'lookup', 'show', 'list', 'generate', 'get', 'check',
  'customer', 'customers', 'ledger', 'khata', 'khaata', 'khate', 'statement', 'transaction',
  'transactions', 'entries', 'payment', 'payments', 'credit', 'credits', 'udhaar', 'udhar',
  'naya', 'nayi', 'shamil', 'karo', 'kar', 'do', 'dein', 'dena', 'dikhao', 'batao', 'bataiye',
  'dhoondo', 'banao', 'phone', 'number', 'mobile', 'with', 'named', 'name', 'account',
  'ka', 'ke', 'ki', 'ko', 'ne', 'se', 'mein', 'me', 'par', 'pe', 'for', 'to', 'of', 'the', 'is',
  'are', 'how', 'much', 'does', 'owe', 'owes', 'remaining', 'total', 'balance', 'kitna', 'kitne',
  'kitni', 'baqi', 'baki', 'hisaab', 'hisab', 'paise', 'paisay', 'rupay', 'rupaye', 'rupe', 'rupee', 'rupees', 'pkr', 'rs',
  'hai', 'hain', 'hua', 'hui', 'huay', 'diye', 'diya', 'di', 'wapas', 'wapis', 'jama', 'karwaye', 'karwaya', 'kiye',
  'kardi', 'kardiye', 'bheja', 'bheje', 'liya', 'liye', 'lena', 'aur', 'and', 'aaj', 'today', 'abhi', 'likh', 'lo', 'kya', 'kis', 'kisi', 'kaun', 'sab',
  'tere', 'mere', 'uska', 'unke', 'apne', 'paas', 'pas', 'paid', 'usne', 'us', 'unho', 'unhone', 'woh', 'wo',
])

function phoneticKey(word) {
  let s = String(word || '').toLowerCase().replace(/[^a-z]/g, '')
  if (!s) return ''
  s = s
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/sh/g, 's')
    .replace(/ch/g, 'c')
    .replace(/q/g, 'k')
    .replace(/w/g, 'v')
    .replace(/ee|ea|ii|ie|ei/g, 'i')
    .replace(/oo|uu|ou/g, 'u')
    .replace(/([aeiou])h(?![aeiou])/g, '$1')
    .replace(/aa+/g, 'a')
  // Collapse consecutive repeated letters while keeping distinct vowels (so Amir != Ammar)
  return s.replace(/(.)\1+/g, '$1')
}

function dedupSortedChars(word) {
  const clean = String(word || '').toLowerCase().replace(/[^a-z]/g, '')
  return [...new Set(clean)].sort().join('')
}

function levenshtein(a, b) {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    }
  }
  return dp[m][n]
}

function scoreNameSimilarity(queryTokens, custFullName) {
  const fullLower = custFullName.toLowerCase().trim()
  const custTokens = fullLower.split(/\s+/).filter((t) => t.length >= 2)
  let best = 0
  let matchType = 'none'
  let matchedWord = ''

  for (const qt of queryTokens) {
    if (qt.length < 2) continue
    const qPhon = phoneticKey(qt)
    const qSorted = dedupSortedChars(qt)
    for (const ct of [fullLower, ...custTokens]) {
      if (qt === ct) {
        return { score: 1.0, matchType: 'exact', matchedWord: qt }
      }
      const cPhon = phoneticKey(ct)
      const cSorted = dedupSortedChars(ct)
      if (qPhon && cPhon && qPhon === cPhon) {
        const s = 0.91
        if (s > best) {
          best = s
          matchType = 'phonetic'
          matchedWord = qt
        }
      } else if (qt.length >= 4 && ct.length >= 4 && qSorted === cSorted) {
        // Handles STT letter transpositions like "Aaiqb" -> "Aqib"
        const s = 0.89
        if (s > best) {
          best = s
          matchType = 'phonetic'
          matchedWord = qt
        }
      } else {
        const dist = levenshtein(qt, ct)
        const maxLen = Math.max(qt.length, ct.length)
        const rawSim = maxLen > 0 ? 1 - dist / maxLen : 0
        const phonDist = qPhon && cPhon ? levenshtein(qPhon, cPhon) : 99
        const phonMax = Math.max(qPhon.length, cPhon.length)
        const phonSim = phonMax > 0 ? 1 - phonDist / phonMax : 0
        const combined = Math.max(rawSim, phonSim * 0.9)
        if (combined >= 0.74 && combined > best) {
          best = combined
          matchType = 'fuzzy'
          matchedWord = qt
        }
      }
    }
  }
  return { score: best, matchType, matchedWord }
}

/**
 * Unified phonetic & fuzzy customer resolver used by Voice, Text, and Shop Manager tools.
 * Never guesses when multiple candidates are similarly plausible.
 */
export async function resolveCustomerCandidates(db, inputTextOrName, preloadedCustomers = null) {
  const raw = String(inputTextOrName || '').trim()
  if (!raw) {
    return { matched_customer: null, candidates: [], ambiguous_customer: false, match_note: '' }
  }

  let expanded = raw.toLowerCase()
  for (const [urduName, romanName] of Object.entries(URDU_NAME_ALIASES)) {
    if (raw.includes(urduName)) {
      expanded = `${expanded} ${romanName}`
    }
  }

  const rawTokens = expanded
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t) && !FILLER_AND_COMMAND_WORDS.has(t))

  if (rawTokens.length === 0) {
    return { matched_customer: null, candidates: [], ambiguous_customer: false, match_note: '' }
  }

  const customers = preloadedCustomers
    ? preloadedCustomers
    : (await db.query(`SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC`)).rows

  const scored = []
  for (const c of customers) {
    let { score, matchType, matchedWord } = scoreNameSimilarity(rawTokens, c.full_name)
    const custTokens = c.full_name.toLowerCase().trim().split(/\s+/).filter((t) => t.length >= 2)
    // Never auto-merge a multi-word name (e.g. "Abdullah Hasan"/"Abdullah Hassan") into a single-word customer ("Hassan")
    if (rawTokens.length >= 2 && custTokens.length === 1 && score >= 0.68 && c.full_name.toLowerCase().trim() !== rawTokens.join(' ')) {
      score = Math.min(score, 0.72)
      matchType = 'partial'
    }
    if (score >= 0.68) {
      scored.push({ customer: c, score, matchType, matchedWord })
    }
  }
  scored.sort((a, b) => b.score - a.score)

  if (scored.length === 0) {
    return { matched_customer: null, candidates: [], ambiguous_customer: false, match_note: '' }
  }

  const serializeCand = async (item) => {
    const totals = await computeCustomerTotals(db, item.customer.id)
    return {
      id: Number(item.customer.id),
      full_name: item.customer.full_name,
      phone_number: item.customer.phone_number,
      current_balance: totals.current_balance,
      credit_limit: Number(item.customer.credit_limit),
      match_score: Number(item.score.toFixed(2)),
      match_type: item.matchType,
      matched_word: item.matchedWord,
    }
  }

  const top = scored[0]
  const second = scored[1]
  const isClearWinner =
    top.score >= 0.75 &&
    (!second || (top.score === 1.0 && second.score < 0.95) || top.score - second.score >= 0.14)

  if (isClearWinner) {
    const matched = await serializeCand(top)
    const matchNote =
      top.matchType !== 'exact'
        ? `Phonetic/fuzzy match: "${top.matchedWord}" → ${matched.full_name}. Please verify before saving.`
        : ''
    return {
      matched_customer: matched,
      candidates: [matched],
      ambiguous_customer: false,
      match_note: matchNote,
    }
  }

  const candidates = []
  for (const item of scored.slice(0, 4)) {
    candidates.push(await serializeCand(item))
  }
  return {
    matched_customer: null,
    candidates,
    ambiguous_customer: true,
    match_note:
      candidates.length === 1
        ? `Uncertain match: "${candidates[0].matched_word}" resembles ${candidates[0].full_name}. Click "${candidates[0].full_name}" below if intended, or add as a new customer.`
        : `Multiple possible customer matches found (${candidates.map((c) => c.full_name).join(', ')}). Please select the correct customer.`,
  }
}

export async function matchCustomer(db, nameHint, preloadedCustomers = null) {
  const res = await resolveCustomerCandidates(db, nameHint, preloadedCustomers)
  return res.matched_customer
}

function extractPhoneHint(text) {
  const m = String(text || '').match(/(?:\+?92|0)[\s-]*3\d{2}[\s-]*\d{7}/)
  if (!m) return null
  return m[0].replace(/[\s-]+/g, '')
}

function cleanCommandNamePhrase(text) {
  return String(text || '')
    .replace(/(?:\+?92|0)[\s-]*3\d{2}[\s-]*\d{7}/g, ' ')
    .replace(
      /\b(add|new|create|search|find|lookup|show|list|generate|get|check|customer|customers|ledger|khata|khaata|statement|transactions?|payments?|credits?|udhaar|udhar|naya|nayi|shamil|karo|kar|do|dein|dikhao|batao|dhoondo|banao|phone|number|mobile|with|named|name|ka|ke|ki|ko|for|to|of)\b/gi,
      ' ',
    )
    .replace(/[:,'".-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export async function ruleParseCommand(db, text, preloadedCustomers = null) {
  const raw = String(text || '').trim()
  const normText = normalizeVoiceTranscript(raw)
  const phoneDetected = extractPhoneHint(normText)
  // Strip phone number before matching PKR currency amounts
  const textWithoutPhone = phoneDetected
    ? normText.replace(/(?:\+?92|0)[\s-]*3\d{2}[\s-]*\d{7}/g, ' ')
    : normText
  let lower = textWithoutPhone.toLowerCase()
  for (const [urduName, romanName] of Object.entries(URDU_NAME_ALIASES)) {
    if (raw.includes(urduName) || normText.includes(urduName)) {
      lower = `${lower} ${romanName}`
    }
  }

  const amtMatch = lower.match(/(?:rs\.?|pkr|rupaye?|rupees|روپے)?\s*(\d[\d,]*(?:\.\d{1,2})?)/)
  const amount = amtMatch ? Number(amtMatch[1].replace(/,/g, '')) : null

  const customers = preloadedCustomers
    ? preloadedCustomers
    : (await db.query(`SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC`)).rows

  const resolved = await resolveCustomerCandidates(db, textWithoutPhone, customers)
  const matched = resolved.matched_customer

  let detectedName = matched ? matched.full_name : null
  if (!detectedName) {
    const strippedRaw = raw
      .replace(/^\s*(?:yaar|yar|bhai|janu|zara|please|ok|acha|suno)\s+/i, '')
      .trim()
    const nameHint = strippedRaw.match(
      /^\s*([A-Za-z\u0600-\u06FF]+(?:\s+[A-Za-z\u0600-\u06FF]+)?)(?:\s*,\s*|\s+(?:ka|ke|ki|ko|ne|کا|کے|کی|کو|نے)(?=\s|$|[,.!?؛۔]))/i,
    )
    if (nameHint) {
      const rawHint = nameHint[1].trim()
      const alias = URDU_NAME_ALIASES[rawHint]
      detectedName = alias
        ? alias.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
        : rawHint
    } else {
      const engHint = strippedRaw.match(
        /\b(?:to|for|does)\s+([A-Za-z][A-Za-z\s'-]{1,40}?)(?:'s)?\s+(?:account|khata|owe|balance)\b/i,
      )
      if (engHint) {
        detectedName = engHint[1].trim()
      } else {
        const leadingName = strippedRaw.match(
          /^\s*([A-Za-z\u0600-\u06FF]+(?:\s+[A-Za-z\u0600-\u06FF]+){0,2}?)(?=\s+(?:rs\.?|pkr|\d))/i,
        )
        if (leadingName) {
          const candidatePhrase = cleanCommandNamePhrase(leadingName[1])
          if (candidatePhrase) detectedName = candidatePhrase
        }
      }
    }
  }

  const hasCreditWord =
    /\b(udhaar|udhar|credit|add|borrow|khata|khate)\b/i.test(lower) ||
    ['ادھار', 'شامل', 'ایڈ', 'کھاتے', 'کھاتہ', 'کریڈٹ'].some((w) => lower.includes(w))
  const hasPaymentWord =
    /\b(payment|pay|paid|diye|diya|wapas|jama|karwaye|kiye|receive|received|clear|di hain|kar di|bheje)\b/i.test(lower) ||
    ['پیمنٹ', 'دیے', 'دیا', 'جمع', 'واپس', 'کیئے', 'وصول'].some((w) => lower.includes(w))

  // 1. Add Customer command (when no transaction amount is spoken)
  const isAddCustomer =
    (/\b(add|new|create|naya|nayi|shamil)\s+(?:a\s+)?customer\b/i.test(lower) ||
      /\bcustomer\s+(?:add|create|shamil)\b/i.test(lower) ||
      (/(?:کسٹمر)/.test(raw) && /(?:شامل|ایڈ|نیا)/.test(raw))) &&
    amount === null
  if (isAddCustomer) {
    const cleanedName = detectedName || cleanCommandNamePhrase(textWithoutPhone)
    return {
      intent: 'add_customer',
      tx_type: null,
      amount: null,
      customer_name_detected: cleanedName || null,
      phone_number_detected: phoneDetected,
      matched_customer: matched,
      description: raw,
      requires_confirmation: true,
      mode: 'fast_local_rule',
    }
  }

  // 2. Show Outstanding Balances summary (only when no specific customer is mentioned)
  const isOutstandingQuery =
    (/\b(outstanding|unpaid|sab ka udhaar|kis kis ka|all balances)\b/i.test(lower) ||
      (/\b(baqi|baki)\b/i.test(lower) && !matched && !detectedName) ||
      /(?:بقایا|ادھار کی لسٹ)/.test(raw)) &&
    amount === null &&
    !matched &&
    !detectedName
  if (isOutstandingQuery) {
    return {
      intent: 'outstanding_summary',
      tx_type: null,
      amount: null,
      customer_name_detected: null,
      matched_customer: null,
      description: raw,
      requires_confirmation: false,
      mode: 'fast_local_rule',
    }
  }

  // 3. Ledger / Account / Statement lookup command (without explicit credit/payment amount)
  const isLedgerQuery =
    (/\b(ledger|statement|hisab kitab|history|khata|khaata|account|profile|details?)\b/i.test(lower) ||
      /(?:کھاتہ|لیجر|اسٹیٹمنٹ|اکاؤنٹ)/.test(raw)) &&
    amount === null &&
    !(hasCreditWord && /\b(add|do|karo|dein)\b/i.test(lower) && !/\b(account|profile|details?|ledger|statement|khata|khaata)\b/i.test(lower)) &&
    !hasPaymentWord
  if (isLedgerQuery) {
    return {
      intent: 'ledger_report',
      tx_type: null,
      amount: null,
      customer_name_detected: detectedName || cleanCommandNamePhrase(textWithoutPhone) || null,
      matched_customer: matched,
      description: raw,
      requires_confirmation: false,
      mode: 'fast_local_rule',
    }
  }

  // 4. Search Transactions command
  const isSearchTx =
    /\b(search|find|show|list|dikhao|dhoondo|check|recent)\b/i.test(lower) &&
    /\b(transactions?|entries|payments?|credits?|history)\b/i.test(lower) &&
    amount === null
  if (isSearchTx) {
    const filterType = hasPaymentWord && !hasCreditWord ? 'payment' : hasCreditWord && !hasPaymentWord ? 'credit' : null
    return {
      intent: 'search_transactions',
      tx_type: filterType,
      amount: null,
      today_only: /\b(aaj|today)\b/i.test(lower),
      customer_name_detected: detectedName,
      matched_customer: matched,
      description: raw,
      requires_confirmation: false,
      mode: 'fast_local_rule',
    }
  }

  // 5. Search Customer command
  const isSearchCustomer =
    (/\b(search|find|lookup|dhoondo|dikhao|list|show)\b/i.test(lower) &&
      /\b(customers?|grahak)\b/i.test(lower)) ||
    /\bcustomer\s+(?:search|dhoondo)\b/i.test(lower)
  if (isSearchCustomer && amount === null) {
    const searchQuery = cleanCommandNamePhrase(textWithoutPhone)
    return {
      intent: 'search_customer',
      tx_type: null,
      amount: null,
      search_query: searchQuery || detectedName || '',
      customer_name_detected: detectedName || searchQuery || null,
      matched_customer: matched,
      description: raw,
      requires_confirmation: false,
      mode: 'fast_local_rule',
    }
  }

  // 6. Store-level Today / Monthly Summary Queries (e.g. "Aaj kitna udhaar diya?", "Aaj kitni payments receive hui?")
  const hasQuestionCue =
    /\b(balance|batao|bataiye|kitna|kitne|kitni|baqi|baki|hisaab|hisab|total|how much|owe|owes|remaining|check|dekhna)\b/i.test(lower) ||
    raw.includes('?') ||
    ['بیلنس', 'بالنس', 'حساب', 'کتنا', 'کتنے', 'کتنی', 'باقی', 'بتاؤ', 'ٹوٹل'].some((w) => lower.includes(w))

  const hasStoreTimeCue =
    /\b(aaj|today|is month|this month|mahine)\b/i.test(lower) ||
    ['آج', 'اس مہینے'].some((w) => raw.includes(w))

  if (hasQuestionCue && hasStoreTimeCue && amount === null && !matched && !detectedName) {
    const isPaymentStoreQ = /(?:\b(?:payment|payments|receive|received|jama|wapas|wapis)\b|موصول|پیمنٹ|وصول)/i.test(lower)
    const isCreditStoreQ = /(?:\b(?:udhaar|udhar|credit)\b|ادھار)/i.test(lower)
    const scope = isPaymentStoreQ && !isCreditStoreQ
      ? 'today_payments'
      : isCreditStoreQ && !isPaymentStoreQ
        ? 'today_credit'
        : 'store_summary'
    return {
      intent: 'store_query',
      query_scope: scope,
      tx_type: scope === 'today_payments' ? 'payment' : scope === 'today_credit' ? 'credit' : null,
      amount: null,
      customer_name_detected: null,
      matched_customer: null,
      candidate_customers: [],
      ambiguous_customer: false,
      description: raw,
      requires_confirmation: false,
      mode: 'fast_local_rule',
    }
  }

  // 7. Single-customer Balance Query (never treat a question without an amount as a new customer!)

  const isBalanceQuery =
    (hasQuestionCue && amount === null) ||
    (hasQuestionCue && !(hasCreditWord || hasPaymentWord))

  if (isBalanceQuery) {
    return {
      intent: 'balance_query',
      tx_type: null,
      amount: null,
      customer_name_detected: detectedName,
      matched_customer: matched,
      candidate_customers: resolved.candidates,
      ambiguous_customer: resolved.ambiguous_customer,
      match_note: resolved.match_note || undefined,
      description: raw,
      requires_confirmation: false,
      mode: 'fast_local_rule',
    }
  }

  // 7. Strict Transaction Validation — never generate a transaction draft from unclear/random speech
  const explicitCredit =
    /\b(udhaar|udhar|credit|borrow|add)\b/i.test(lower) || lower.includes('ادھار')
  let txType = null
  let clarityReason = ''
  if (hasPaymentWord && !explicitCredit) {
    txType = 'payment'
  } else if (explicitCredit && !hasPaymentWord) {
    txType = 'credit'
  } else if (hasCreditWord && !hasPaymentWord) {
    txType = 'credit'
  } else if (hasPaymentWord && explicitCredit) {
    clarityReason = 'Command mentions both credit and payment — please clarify whether this is Credit (Udhaar) or Payment.'
  } else if (amount !== null && amount > 0) {
    clarityReason = `Transaction type is unclear${matched ? ` for ${matched.full_name}` : ''} (Rs. ${amount}). Please specify whether this is Credit (Udhaar) or Payment Received.`
  } else {
    clarityReason = 'Unclear voice or text command: no valid PKR amount and transaction type detected. Please repeat or clarify (e.g., "Anas ko 500 ka udhaar do" or "Anas ka balance batao").'
  }

  const hasValidAmount = amount !== null && Number.isFinite(amount) && amount > 0
  const hasCustomer = Boolean(matched || detectedName)

  if (!txType || !hasValidAmount || !hasCustomer) {
    if (!hasValidAmount && txType && !clarityReason) {
      clarityReason = 'Amount is missing or invalid. Please specify a valid PKR amount.'
    } else if (!hasCustomer && !clarityReason) {
      clarityReason = 'Customer name could not be identified. Please include the customer name.'
    }
    return {
      intent: 'unclear_intent',
      tx_type: txType,
      amount: hasValidAmount ? amount : null,
      customer_name_detected: detectedName,
      matched_customer: matched,
      candidate_customers: resolved.candidates,
      ambiguous_customer: resolved.ambiguous_customer,
      match_note: resolved.match_note || undefined,
      clarification_needed: true,
      clarification_reason: clarityReason,
      description: raw,
      requires_confirmation: false,
      ambiguous: true,
      ambiguity_reason: clarityReason,
      mode: 'fast_local_rule',
    }
  }

  return {
    intent: 'transaction_draft',
    tx_type: txType,
    amount,
    customer_name_detected: detectedName,
    matched_customer: matched,
    candidate_customers: resolved.candidates,
    ambiguous_customer: resolved.ambiguous_customer,
    match_note: resolved.match_note || undefined,
    description: raw,
    requires_confirmation: true,
    ambiguous: resolved.ambiguous_customer,
    ambiguity_reason: resolved.match_note || undefined,
    idempotency_key: crypto.randomUUID(),
    mode: 'fast_local_rule',
  }
}

async function hydrateIntentActionData(db, result, customers) {
  if (!result || !['outstanding_summary', 'search_customer', 'search_transactions', 'ledger_report', 'store_query'].includes(result.intent)) {
    return result
  }

  if (result.intent === 'store_query') {
    const metrics = await getDashboardMetrics(db)
    const scope = result.query_scope || 'store_summary'
    const summaryText =
      scope === 'today_credit'
        ? `Aaj total Rs. ${Number(metrics.today_credit || 0).toLocaleString('en-US')} ka udhaar diya gaya hai (Monthly credit: Rs. ${Number(metrics.monthly_credit || 0).toLocaleString('en-US')}).`
        : scope === 'today_payments'
          ? `Aaj total Rs. ${Number(metrics.today_payments || 0).toLocaleString('en-US')} payments receive hui hain (Monthly payments: Rs. ${Number(metrics.monthly_payments || 0).toLocaleString('en-US')}).`
          : `Aaj ka khata: Credit Rs. ${Number(metrics.today_credit || 0).toLocaleString('en-US')}, Payments Rs. ${Number(metrics.today_payments || 0).toLocaleString('en-US')}, Total Outstanding Rs. ${Number(metrics.total_outstanding_credit || 0).toLocaleString('en-US')}.`
    result.action_data = {
      scope,
      summary_text: summaryText,
      today_credit: Number(metrics.today_credit || 0),
      today_payments: Number(metrics.today_payments || 0),
      monthly_credit: Number(metrics.monthly_credit || 0),
      monthly_payments: Number(metrics.monthly_payments || 0),
      total_outstanding_credit: Number(metrics.total_outstanding_credit || 0),
    }
    return result
  }

  if (result.intent === 'outstanding_summary') {
    const outList = []
    let totalOutstanding = 0
    for (const c of customers) {
      const totals = await computeCustomerTotals(db, c.id)
      if (totals.current_balance > 0) {
        totalOutstanding = Number((totalOutstanding + totals.current_balance).toFixed(2))
        outList.push({
          id: Number(c.id),
          full_name: c.full_name,
          phone_number: c.phone_number,
          current_balance: totals.current_balance,
          credit_limit: Number(c.credit_limit),
        })
      }
    }
    outList.sort((a, b) => b.current_balance - a.current_balance)
    result.action_data = {
      total_outstanding: totalOutstanding,
      count: outList.length,
      customers: outList,
    }
    return result
  }

  if (result.intent === 'search_customer') {
    const needle = String(result.search_query || result.customer_name_detected || '').trim().toLowerCase()
    const filtered = needle
      ? customers.filter(
          (c) =>
            c.full_name.toLowerCase().includes(needle) ||
            String(c.phone_number || '').toLowerCase().includes(needle),
        )
      : customers
    const out = []
    for (const c of filtered.slice(0, 20)) {
      const totals = await computeCustomerTotals(db, c.id)
      out.push({
        id: Number(c.id),
        full_name: c.full_name,
        phone_number: c.phone_number,
        current_balance: totals.current_balance,
        credit_limit: Number(c.credit_limit),
      })
    }
    result.action_data = {
      query: needle,
      count: out.length,
      customers: out,
    }
    return result
  }

  if (result.intent === 'search_transactions') {
    const where = [`t.confirmation_status = 'confirmed'`]
    const params = []
    let idx = 1
    if (result.matched_customer?.id) {
      where.push(`t.customer_id = $${idx++}`)
      params.push(Number(result.matched_customer.id))
    }
    if (result.tx_type && ['credit', 'payment'].includes(result.tx_type)) {
      where.push(`t.tx_type = $${idx++}`)
      params.push(result.tx_type)
    }
    params.push(50)
    const { rows } = await db.query(
      `SELECT t.*, c.full_name AS customer_name
       FROM transactions t
       LEFT JOIN customers c ON c.id = t.customer_id
       WHERE ${where.join(' AND ')}
       ORDER BY t.tx_date DESC, t.id DESC
       LIMIT $${idx}`,
      params,
    )
    const todayStr = nowKarachiParts().dateStr
    const filteredRows = result.today_only
      ? rows.filter((r) => toDateString(r.tx_date) === todayStr)
      : rows
    const serialized = []
    for (const t of filteredRows.slice(0, 20)) {
      serialized.push(await serializeTransaction(db, t))
    }
    result.action_data = {
      count: serialized.length,
      today_only: Boolean(result.today_only),
      tx_type: result.tx_type || null,
      customer_name: result.matched_customer?.full_name || null,
      transactions: serialized,
    }
    return result
  }

  if (result.intent === 'ledger_report') {
    if (result.matched_customer?.id) {
      const custId = Number(result.matched_customer.id)
      const [totals, txRes] = await Promise.all([
        computeCustomerTotals(db, custId),
        db.query(
          `SELECT t.*, c.full_name AS customer_name
           FROM transactions t
           LEFT JOIN customers c ON c.id = t.customer_id
           WHERE t.customer_id = $1 AND t.confirmation_status = 'confirmed'
           ORDER BY t.tx_date DESC, t.id DESC
           LIMIT 20`,
          [custId],
        ),
      ])
      const txs = []
      for (const r of txRes.rows) txs.push(await serializeTransaction(db, r))
      result.action_data = {
        scope: 'customer',
        customer: {
          ...result.matched_customer,
          total_credit: totals.total_credit,
          total_payments: totals.total_payments,
          current_balance: totals.current_balance,
        },
        transactions: txs,
      }
    } else {
      const [metrics, txRes] = await Promise.all([
        getDashboardMetrics(db),
        db.query(
          `SELECT t.*, c.full_name AS customer_name
           FROM transactions t
           LEFT JOIN customers c ON c.id = t.customer_id
           WHERE t.confirmation_status = 'confirmed'
           ORDER BY t.tx_date DESC, t.id DESC
           LIMIT 20`,
        ),
      ])
      const txs = []
      for (const r of txRes.rows) txs.push(await serializeTransaction(db, r))
      result.action_data = {
        scope: 'store',
        summary: {
          total_customers: metrics.total_customers,
          total_outstanding_credit: metrics.total_outstanding_credit,
          today_credit: metrics.today_credit,
          today_payments: metrics.today_payments,
        },
        transactions: txs,
      }
    }
  }
  return result
}

async function attachPendingCustomerSession(db, result, transcript, langMode = 'roman_urdu') {
  const detectedName = String(result.customer_name_detected || '').trim()
  if (result.intent === 'transaction_draft' && !result.matched_customer && detectedName) {
    const token = crypto.randomUUID().replace(/-/g, '')
    const amt = result.amount !== null && result.amount !== undefined ? Number(result.amount.toFixed(2)) : null
    const { timestamp } = nowKarachiParts()
    await db.query(
      `INSERT INTO pending_voice_sessions
        (session_token, transcript, output_language, customer_name, tx_type, amount, description, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'awaiting_phone', $8)`,
      [
        token,
        transcript || result.description || '',
        langMode || 'roman_urdu',
        detectedName,
        result.tx_type || 'credit',
        amt,
        result.description || transcript || '',
        timestamp,
      ],
    )
    result.new_customer_required = true
    result.pending_session_token = token
    result.prompt_message = `New customer detected: ${detectedName}. Please enter mobile number.`
  } else {
    result.new_customer_required = false
    result.pending_session_token = null
  }
  return result
}

export async function completePendingVoiceCustomer(db, sessionToken, phoneNumber) {
  return db.withTransaction(async (txDb) => {
    const sessRes = await txDb.query(
      `SELECT * FROM pending_voice_sessions WHERE session_token = $1 LIMIT 1`,
      [sessionToken],
    )
    const session = sessRes.rows[0]
    if (!session) throw new HttpError(404, 'Pending voice session not found.')
    if (session.status === 'cancelled') {
      throw new HttpError(400, 'This pending voice transaction was cancelled.')
    }

    if (session.created_customer_id) {
      const existingRes = await txDb.query(`SELECT * FROM customers WHERE id = $1`, [
        session.created_customer_id,
      ])
      if (existingRes.rows[0]) {
        const custOut = await serializeCustomer(txDb, existingRes.rows[0])
        return {
          customer: custOut,
          pending_session_token: session.session_token,
          tx_type: session.tx_type,
          amount: session.amount !== null ? Number(session.amount) : null,
          description: session.description,
          transcript: session.transcript,
          output_language: session.output_language,
          status: session.status,
        }
      }
    }

    const normPhone = normalizePakistaniPhone(phoneNumber)
    const conflict = await txDb.query(
      `SELECT id, full_name FROM customers WHERE phone_number = $1 LIMIT 1`,
      [normPhone],
    )
    if (conflict.rows[0]) {
      throw new HttpError(
        409,
        `Mobile number ${normPhone} already belongs to ${conflict.rows[0].full_name}. Please enter a new number or select ${conflict.rows[0].full_name}.`,
      )
    }

    const { timestamp } = nowKarachiParts()
    const insCust = await txDb.query(
      `INSERT INTO customers
        (full_name, phone_number, whatsapp_number, credit_limit, whatsapp_consent, reminder_enabled, is_demo, created_at, updated_at)
       VALUES ($1, $2, $2, 20000.00, TRUE, TRUE, FALSE, $3, $3)
       RETURNING *`,
      [session.customer_name, normPhone, timestamp],
    )
    const customer = insCust.rows[0]

    await txDb.query(
      `UPDATE pending_voice_sessions
       SET created_customer_id = $1, status = 'ready_for_confirmation'
       WHERE id = $2`,
      [customer.id, session.id],
    )

    await logAudit(txDb, 'customer', customer.id, 'customer_created_via_voice', {
      full_name: customer.full_name,
      phone_number: normPhone,
      pending_session_token: session.session_token,
    })

    const custOut = await serializeCustomer(txDb, customer)
    return {
      customer: custOut,
      pending_session_token: session.session_token,
      tx_type: session.tx_type,
      amount: session.amount !== null ? Number(session.amount) : null,
      description: session.description,
      transcript: session.transcript,
      output_language: session.output_language,
      status: 'ready_for_confirmation',
    }
  })
}

export async function cancelPendingVoiceSession(db, sessionToken) {
  const res = await db.query(
    `SELECT * FROM pending_voice_sessions WHERE session_token = $1 LIMIT 1`,
    [sessionToken],
  )
  const session = res.rows[0]
  if (!session) throw new HttpError(404, 'Pending voice session not found.')
  let status = session.status
  if (!['completed', 'cancelled'].includes(status)) {
    await db.query(`UPDATE pending_voice_sessions SET status = 'cancelled' WHERE id = $1`, [
      session.id,
    ])
    status = 'cancelled'
  }
  return { pending_session_token: sessionToken, status }
}

export async function markPendingVoiceCompleted(db, sessionToken) {
  const res = await db.query(
    `SELECT * FROM pending_voice_sessions WHERE session_token = $1 LIMIT 1`,
    [sessionToken],
  )
  const session = res.rows[0]
  if (session && session.status !== 'cancelled') {
    await db.query(`UPDATE pending_voice_sessions SET status = 'completed' WHERE id = $1`, [
      session.id,
    ])
    return { pending_session_token: sessionToken, status: 'completed' }
  }
  return { pending_session_token: sessionToken, status: session ? session.status : 'unknown' }
}

export async function extractTransactionFromText(
  db,
  commandText,
  { source = 'text', outputLanguage = null, preloadedCustomers = null } = {},
) {
  const settings = getSettings()
  const text = String(commandText || '').trim()
  if (!text) throw new HttpError(400, 'Command text cannot be empty.')

  const customers = preloadedCustomers
    ? preloadedCustomers
    : (await db.query(`SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC`)).rows
  const customerNames = customers.map((c) => c.full_name)

  // Fast deterministic path: skip LLM latency (~4-5s) when rule parser already resolved cleanly
  // and no cross-script translation (e.g. Urdu script -> Roman Urdu/English) is needed.
  const localParsed = await ruleParseCommand(db, text, customers)
  const hasUrduScript = /[\u0600-\u06FF]/.test(text)
  const needsScriptTranslation =
    (outputLanguage === 'roman_urdu' && hasUrduScript) ||
    (outputLanguage === 'english' && hasUrduScript) ||
    (outputLanguage === 'urdu' && !hasUrduScript)

  const clearlyResolvedLocally =
    !needsScriptTranslation &&
    (['outstanding_summary', 'search_customer', 'search_transactions', 'ledger_report', 'store_query', 'unclear_intent'].includes(
      localParsed.intent,
    ) ||
      (localParsed.intent === 'add_customer' && localParsed.customer_name_detected !== null) ||
      (localParsed.customer_name_detected !== null &&
        (localParsed.matched_customer !== null || localParsed.intent === 'transaction_draft') &&
        (localParsed.amount !== null || localParsed.intent === 'balance_query')))

  if (!settings.openai_configured || clearlyResolvedLocally) {
    if (outputLanguage === 'roman_urdu' && hasUrduScript && !localParsed.formatted_transcript) {
      localParsed.formatted_transcript = transliterateUrduToRoman(text)
    }
    await hydrateIntentActionData(db, localParsed, customers)
    if (source === 'voice') {
      await Promise.all([
        attachPendingCustomerSession(db, localParsed, text, outputLanguage || 'roman_urdu'),
        logAi(db, source, text, JSON.stringify(localParsed), 'fast-local-rule', 'success'),
      ])
    } else {
      await logAi(db, source, text, JSON.stringify(localParsed), 'fast-local-rule', 'success')
    }
    return localParsed
  }

  const client = getClient(settings.OPENAI_API_KEY)
  let langInstruction = ''
  if (outputLanguage === 'english') {
    langInstruction = "Also include 'formatted_transcript' translated into concise English. "
  } else if (outputLanguage === 'roman_urdu') {
    langInstruction =
      "Also include 'formatted_transcript' transliterated strictly into Roman Urdu (Latin script). "
  } else if (outputLanguage === 'urdu') {
    langInstruction = "Also include 'formatted_transcript' written in native Urdu script. "
  }

  const systemPrompt =
    'You are an extraction engine for AL JANNAT Store (Pakistani retail store, currency PKR). ' +
    'Customers may speak Urdu, Roman Urdu, or English. ' +
    `Known customers: ${customerNames.join(', ') || 'None'}. ` +
    langInstruction +
    'Return strict JSON with keys: ' +
    '{"intent": "transaction_draft" | "balance_query" | "add_customer" | "search_customer" | "outstanding_summary" | "search_transactions" | "ledger_report", ' +
    '"tx_type": "credit" | "payment" | null, ' +
    '"customer_name": string | null, ' +
    '"phone_number": string | null, ' +
    '"search_query": string | null, ' +
    '"amount": number | null, ' +
    '"description": string, ' +
    '"formatted_transcript": string}. ' +
    'Always extract the customer_name spoken/written in the command even if they are a brand-new customer not in Known customers yet. ' +
    "Words like udhaar/udhar/credit/add mean tx_type='credit'. " +
    "Words like payment/diye/jama/paid/receive mean tx_type='payment'. " +
    "Leave tx_type=null if unclear. Questions asking balance/kitna udhaar mean intent='balance_query'."

  try {
    const resp = await client.chat.completions.create({
      model: settings.OPENAI_TEXT_MODEL,
      response_format: { type: 'json_object' },
      temperature: 0,
      max_tokens: 140,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text },
      ],
    })
    const rawJson = resp.choices?.[0]?.message?.content || '{}'
    const data = JSON.parse(rawJson)
    const detectedName = data.customer_name || localParsed.customer_name_detected
    const matched =
      localParsed.matched_customer &&
      detectedName &&
      localParsed.matched_customer.full_name.toLowerCase() === String(detectedName).trim().toLowerCase()
        ? localParsed.matched_customer
        : await matchCustomer(db, detectedName, customers)
    const resolvedIntent = data.intent || 'transaction_draft'
    const resolvedTxType = data.tx_type ?? null
    const result = {
      intent: resolvedIntent,
      tx_type: resolvedTxType,
      amount: data.amount !== null && data.amount !== undefined ? Number(data.amount) : null,
      customer_name_detected: detectedName,
      phone_number_detected: data.phone_number || localParsed.phone_number_detected || null,
      search_query: data.search_query || localParsed.search_query || null,
      matched_customer: matched,
      description: data.description || text,
      formatted_transcript: data.formatted_transcript || text,
      requires_confirmation: !['balance_query', 'outstanding_summary', 'search_customer', 'search_transactions', 'ledger_report'].includes(resolvedIntent),
      ambiguous: resolvedIntent === 'transaction_draft' && !['credit', 'payment'].includes(resolvedTxType),
      ambiguity_reason:
        resolvedIntent === 'transaction_draft' && !['credit', 'payment'].includes(resolvedTxType)
          ? 'Transaction type is unclear (Credit vs Payment). Please select type before saving.'
          : undefined,
      idempotency_key: resolvedIntent === 'transaction_draft' ? crypto.randomUUID() : undefined,
      mode: 'openai',
    }
    await hydrateIntentActionData(db, result, customers)
    if (source === 'voice') {
      await Promise.all([
        attachPendingCustomerSession(
          db,
          result,
          result.formatted_transcript,
          outputLanguage || 'roman_urdu',
        ),
        logAi(db, source, text, JSON.stringify(result), settings.OPENAI_TEXT_MODEL, 'success'),
      ])
    } else {
      await logAi(db, source, text, JSON.stringify(result), settings.OPENAI_TEXT_MODEL, 'success')
    }
    return result
  } catch (err) {
    const errMsg = String(err?.message || err)
    if (err?.status === 429 && (errMsg.toLowerCase().includes('credit') || errMsg.toLowerCase().includes('quota'))) {
      markOpenAiQuotaExhausted(true, 'credit_balance_exhausted')
    }
    localParsed.openai_fallback_reason = errMsg.slice(0, 200)
    if (outputLanguage === 'roman_urdu' && hasUrduScript) {
      localParsed.formatted_transcript = transliterateUrduToRoman(text)
    }
    await hydrateIntentActionData(db, localParsed, customers)
    if (source === 'voice') {
      await Promise.all([
        attachPendingCustomerSession(db, localParsed, text, outputLanguage || 'roman_urdu'),
        logAi(db, source, text, JSON.stringify(localParsed), 'rule-fallback', 'fallback'),
      ])
    } else {
      await logAi(db, source, text, JSON.stringify(localParsed), 'rule-fallback', 'fallback')
    }
    return localParsed
  }
}

async function callSttEndpointDirect({
  endpointUrl = 'https://api.openai.com/v1/audio/transcriptions',
  apiKey,
  audioBuffer,
  filename,
  mimeType,
  model,
  language,
  prompt,
  timeoutMs = 14000,
}) {
  const form = new FormData()
  const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm'
  form.append('file', new Blob([audioBuffer], { type: cleanMime }), filename || 'voice.webm')
  form.append('model', model)
  if (language) form.append('language', language)
  if (prompt) form.append('prompt', prompt)

  const resp = await fetch(endpointUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const textBody = await resp.text()
  if (!resp.ok) {
    let errMsg = `STT HTTP ${resp.status}`
    let errCode = null
    let errType = null
    try {
      const parsed = JSON.parse(textBody)
      errCode = parsed?.error?.code || null
      errType = parsed?.error?.type || null
      if (parsed?.error?.message) errMsg = `${resp.status} ${parsed.error.message}`
    } catch {
      if (textBody) errMsg = `${resp.status} ${textBody.slice(0, 200)}`
    }
    const err = new Error(errMsg)
    err.status = resp.status
    err.code = errCode
    err.type = errType
    throw err
  }
  const parsed = JSON.parse(textBody || '{}')
  return String(parsed.text || '').trim()
}

const MAX_VERCEL_AUDIO_BYTES = 4.2 * 1024 * 1024 // Vercel serverless body limit is 4.5 MB

async function runStt(db, audioBuffer, filename, outputLanguage = 'roman_urdu', mimeType = 'audio/webm') {
  const settings = getSettings()
  if (!settings.groq_configured && !settings.openai_configured) {
    throw new HttpError(
      503,
      'Neither GROQ_API_KEY nor OPENAI_API_KEY is configured in environment variables. Add one to enable Voice STT or use AI Text Entry.',
    )
  }
  if (!audioBuffer || audioBuffer.length < 100) {
    throw new HttpError(400, 'Audio recording is empty or too short.')
  }
  if (audioBuffer.length > MAX_VERCEL_AUDIO_BYTES) {
    throw new HttpError(
      413,
      'Audio file exceeds 4.2 MB Vercel serverless limit. Please record a shorter clip or compress the audio.',
    )
  }

  const tStart = performance.now()
  const { rows: customers } = await db.query(
    `SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC`,
  )
  const namesHint = customers.map((c) => c.full_name).join(', ')

  let langMode = String(outputLanguage || 'roman_urdu').toLowerCase()
  if (!['roman_urdu', 'english', 'urdu'].includes(langMode)) langMode = 'roman_urdu'

  const configuredModel = settings.OPENAI_STT_MODEL || 'gpt-4o-mini-transcribe'
  const sttModel = configuredModel === 'whisper-1' ? 'gpt-4o-mini-transcribe' : configuredModel
  const activeModel = settings.groq_configured ? settings.GROQ_STT_MODEL : sttModel

  let sttLanguage
  let sttPrompt
  if (langMode === 'english') {
    sttLanguage = 'en'
    sttPrompt = `English retail khata command for Al Jannat Store. Words: credit, payment, balance, udhaar, rupees. Customers: ${namesHint}.`
  } else if (langMode === 'urdu') {
    sttLanguage = 'ur'
    sttPrompt = `الجنت سٹور اردو کھاتہ کمانڈ۔ الفاظ: ادھار، بیلنس، روپے، پیمنٹ، آج، کتنا، واپس۔ کسٹمرز: عاقب، شاہمیر، عمار، حسن، صالح، انس، ${namesHint}۔`
  } else {
    sttPrompt = `Roman Urdu in Latin alphabet ONLY (never Devanagari or Arabic script). Examples: Aqib ka balance kitna hai? Shahmeer ko 500 rupay ka udhaar do. Ali ne 2000 rupay wapis kiye. Aaj kitna udhaar diya? Aaj kitni payments receive hui? Customers: ${namesHint}.`
  }

  let transcript = ''
  try {
    if (_clientFactory !== defaultOpenAIClientFactory) {
      // Test mock path
      const client = getClient(settings.OPENAI_API_KEY)
      const audioFile = await toFile(audioBuffer, filename || 'voice.webm')
      const res = await client.audio.transcriptions.create({
        model: sttModel,
        file: audioFile,
        ...(sttLanguage ? { language: sttLanguage } : {}),
        prompt: sttPrompt,
      })
      transcript = String(res.text || '').trim()
    } else {
      // 1. Low-latency Groq Whisper primary when GROQ_API_KEY is configured (~200-500ms)
      let groqErr = null
      if (settings.groq_configured) {
        try {
          transcript = await callSttEndpointDirect({
            endpointUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
            apiKey: settings.GROQ_API_KEY,
            audioBuffer,
            filename,
            mimeType,
            model: settings.GROQ_STT_MODEL || 'whisper-large-v3-turbo',
            language: sttLanguage,
            prompt: sttPrompt,
            timeoutMs: 12000,
          })
        } catch (err) {
          groqErr = err
          if (!settings.openai_configured) {
            const st = Number(err?.status || 0)
            if (st === 401 || st === 403) {
              throw new HttpError(503, 'Groq API authentication failed. Please verify GROQ_API_KEY.')
            }
            if (st === 429) {
              throw new HttpError(429, `Groq STT HTTP 429: ${String(err?.message || 'rate limit exceeded').slice(0, 180)}`)
            }
            if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
              throw new HttpError(504, 'Groq STT upstream timed out. Please try a shorter clip.')
            }
            throw err
          }
        }
      }

      // 2. OpenAI STT primary (when Groq not set) or fallback if Groq errored
      if (!transcript && settings.openai_configured) {
        try {
          transcript = await callSttEndpointDirect({
            endpointUrl: 'https://api.openai.com/v1/audio/transcriptions',
            apiKey: settings.OPENAI_API_KEY,
            audioBuffer,
            filename,
            mimeType,
            model: sttModel,
            language: sttLanguage,
            prompt: sttPrompt,
            timeoutMs: 14000,
          })
          markOpenAiQuotaExhausted(false)
        } catch (primaryErr) {
          const status = Number(primaryErr?.status || 0)
          if (status === 401 || status === 403) {
            throw new HttpError(
              503,
              'OpenAI API authentication failed. Please verify OPENAI_API_KEY in Vercel environment variables.',
            )
          }
          if (status === 429) {
            const code = String(primaryErr?.code || '').toLowerCase()
            if (code === 'insufficient_quota' || code === 'credit_balance_exhausted' || String(primaryErr?.message || '').toLowerCase().includes('credit')) {
              markOpenAiQuotaExhausted(true, code || 'credit_balance_exhausted')
            }
            const detailMsg =
              code === 'insufficient_quota'
                ? 'OpenAI API quota/billing exceeded (insufficient_quota). Please add credits or replace OPENAI_API_KEY in Vercel environment variables.'
                : code === 'rate_limit_exceeded'
                  ? 'OpenAI STT rate limit exceeded (rate_limit_exceeded). Please wait a moment and retry.'
                  : `OpenAI STT HTTP 429 (${code || 'rate_limit'}): ${String(primaryErr?.message || 'quota or rate limit exceeded').slice(0, 180)}`
            throw new HttpError(429, detailMsg)
          }
          if (primaryErr?.name === 'TimeoutError' || primaryErr?.name === 'AbortError') {
            throw new HttpError(
              504,
              'Speech-to-text upstream timed out. Please speak a shorter command or use AI Text Entry.',
            )
          }
          if (sttModel !== 'whisper-1') {
            transcript = await callSttEndpointDirect({
              endpointUrl: 'https://api.openai.com/v1/audio/transcriptions',
              apiKey: settings.OPENAI_API_KEY,
              audioBuffer,
              filename,
              mimeType,
              model: 'whisper-1',
              language: sttLanguage,
              prompt: sttPrompt,
              timeoutMs: 14000,
            })
          } else {
            throw groqErr || primaryErr
          }
        }
      }
    }
  } catch (err) {
    await logAi(db, 'voice', filename || 'audio', String(err?.message || err), activeModel, 'failed')
    if (err instanceof HttpError) throw err
    throw new HttpError(502, `Speech-to-text failed: ${String(err?.message || err).slice(0, 250)}`)
  }

  const sttMs = Math.round(performance.now() - tStart)
  return { transcript, langMode, sttMs, customers }
}

export async function transcribeVoiceOnly(
  db,
  audioBuffer,
  filename,
  outputLanguage = 'roman_urdu',
  mimeType = 'audio/webm',
) {
  const { transcript, langMode, sttMs, customers } = await runStt(
    db,
    audioBuffer,
    filename,
    outputLanguage,
    mimeType,
  )
  const hasUrduScript = /[\u0600-\u06FF]/.test(transcript)

  const fast = await ruleParseCommand(db, transcript, customers)
  const scriptMatches = !(['roman_urdu', 'english'].includes(langMode) && hasUrduScript)
  const resolvedLocally =
    Boolean(transcript) &&
    scriptMatches &&
    (['outstanding_summary', 'search_customer', 'search_transactions', 'ledger_report', 'store_query'].includes(
      fast.intent,
    ) ||
      (fast.intent === 'add_customer' && fast.customer_name_detected !== null) ||
      ((fast.matched_customer !== null || fast.customer_name_detected !== null) &&
        (fast.amount !== null || fast.intent === 'balance_query')))

  if (resolvedLocally) {
    fast.transcript = transcript
    fast.output_language = langMode
    fast.latency_ms = sttMs
    fast.mode = 'stt_fast_local_extract'
    await hydrateIntentActionData(db, fast, customers)
    await Promise.all([
      attachPendingCustomerSession(db, fast, transcript, langMode),
      logAi(db, 'voice', transcript, JSON.stringify(fast), getSettings().OPENAI_STT_MODEL, 'success'),
    ])
    return {
      transcript,
      output_language: langMode,
      stt_latency_ms: sttMs,
      needs_llm_extraction: false,
      draft: fast,
    }
  }

  // Resolve in the same serverless invocation if transcript is non-empty, avoiding a 2nd Vercel HTTP round-trip
  if (transcript) {
    const extracted = await extractTransactionFromText(db, transcript, {
      source: 'voice',
      outputLanguage: langMode,
      preloadedCustomers: customers,
    })
    const finalTranscript = extracted.formatted_transcript || transcript
    extracted.transcript = finalTranscript
    extracted.output_language = langMode
    extracted.latency_ms = sttMs
    return {
      transcript: finalTranscript,
      output_language: langMode,
      stt_latency_ms: sttMs,
      needs_llm_extraction: false,
      draft: extracted,
    }
  }

  return {
    transcript,
    output_language: langMode,
    stt_latency_ms: sttMs,
    needs_llm_extraction: false,
    draft: null,
  }
}

export async function transcribeAndExtractVoice(
  db,
  audioBuffer,
  filename,
  outputLanguage = 'roman_urdu',
  mimeType = 'audio/webm',
) {
  const tStart = performance.now()
  const { transcript, langMode, sttMs, customers } = await runStt(
    db,
    audioBuffer,
    filename,
    outputLanguage,
    mimeType,
  )
  const hasUrduScript = /[\u0600-\u06FF]/.test(transcript)

  if (transcript && !(['roman_urdu', 'english'].includes(langMode) && hasUrduScript)) {
    const fast = await ruleParseCommand(db, transcript, customers)
    if (
      (fast.matched_customer !== null || fast.customer_name_detected !== null) &&
      (fast.amount !== null || fast.intent === 'balance_query')
    ) {
      fast.transcript = transcript
      fast.output_language = langMode
      fast.latency_ms = sttMs
      fast.mode = 'stt_fast_local_extract'
      await Promise.all([
        attachPendingCustomerSession(db, fast, transcript, langMode),
        logAi(db, 'voice', transcript, JSON.stringify(fast), getSettings().OPENAI_STT_MODEL, 'success'),
      ])
      return fast
    }
  }

  const extracted = await extractTransactionFromText(db, transcript, {
    source: 'voice',
    outputLanguage: langMode,
    preloadedCustomers: customers,
  })
  const finalTranscript = extracted.formatted_transcript || transcript
  extracted.transcript = finalTranscript
  extracted.output_language = langMode
  extracted.latency_ms = Math.round(performance.now() - tStart)
  return extracted
}

export async function extractReceiptFromImage(db, imageBuffer, mimeType = 'image/jpeg') {
  const settings = getSettings()
  if (!settings.openai_configured) {
    throw new HttpError(
      503,
      'OPENAI_API_KEY is not configured in .env. Please add your OpenAI key to enable Vision receipt recognition.',
    )
  }

  const b64 = imageBuffer.toString('base64')
  const dataUrl = `data:${mimeType || 'image/jpeg'};base64,${b64}`
  const { rows: custRows } = await db.query(`SELECT full_name FROM customers ORDER BY id ASC`)
  const customerNames = custRows.map((c) => c.full_name)

  const client = getClient(settings.OPENAI_API_KEY)
  const prompt =
    'Extract structured retail bill/receipt details for AL JANNAT Store (PKR). ' +
    `Known customers: ${customerNames.join(', ') || 'None'}. ` +
    'Return strict JSON: ' +
    '{"customer_name": string | null, "items": [{"name": string, "quantity": number, "price": number}], ' +
    '"total_amount": number | null, "description": string, "confidence_note": string}. ' +
    'Never guess unreadable digits; state uncertainty in confidence_note.'

  try {
    const resp = await client.chat.completions.create({
      model: settings.OPENAI_VISION_MODEL,
      response_format: { type: 'json_object' },
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ],
    })
    const data = JSON.parse(resp.choices?.[0]?.message?.content || '{}')
    const matched = await matchCustomer(db, data.customer_name)
    const items = Array.isArray(data.items) ? data.items : []
    const summaryDesc =
      data.description ||
      items
        .slice(0, 5)
        .map((it) => `${it.name} x${it.quantity || 1}`)
        .join(', ')

    const result = {
      customer_name_detected: data.customer_name ?? null,
      matched_customer: matched,
      items,
      total_amount:
        data.total_amount !== null && data.total_amount !== undefined
          ? Number(data.total_amount)
          : null,
      description: summaryDesc || 'Receipt bill items',
      confidence_note: data.confidence_note || '',
      requires_confirmation: true,
      mode: 'openai_vision',
    }
    await logAi(db, 'image', 'receipt_upload', JSON.stringify(result), settings.OPENAI_VISION_MODEL, 'success')
    return result
  } catch (err) {
    await logAi(db, 'image', 'receipt_upload', String(err?.message || err), settings.OPENAI_VISION_MODEL, 'failed')
    throw new HttpError(502, `Receipt recognition failed: ${String(err?.message || err).slice(0, 250)}`)
  }
}

async function buildSafeDbContext(db) {
  const metrics = await getDashboardMetrics(db)
  const { rows: custRows } = await db.query(`SELECT * FROM customers ORDER BY id ASC`)
  const customers = []
  for (const c of custRows) {
    customers.push(await serializeCustomer(db, c))
  }

  const topPayer =
    customers.length > 0
      ? customers.reduce((best, c) => (c.total_payments > best.total_payments ? c : best), customers[0])
      : null
  const topDebtor =
    customers.length > 0
      ? customers.reduce((best, c) => (c.current_balance > best.current_balance ? c : best), customers[0])
      : null
  const exceeded = customers.filter((c) => c.over_limit)
  const near = customers.filter((c) => c.near_limit)

  return {
    currency: 'PKR (Rs.)',
    today_credit: metrics.today_credit,
    today_payments: metrics.today_payments,
    monthly_credit: metrics.monthly_credit,
    monthly_payments: metrics.monthly_payments,
    total_outstanding_balance: metrics.total_outstanding_credit,
    total_customers: metrics.total_customers,
    highest_outstanding_customer:
      topDebtor && topDebtor.current_balance > 0
        ? { name: topDebtor.full_name, balance: topDebtor.current_balance }
        : null,
    top_paying_customer:
      topPayer && topPayer.total_payments > 0
        ? { name: topPayer.full_name, total_payments: topPayer.total_payments }
        : null,
    credit_limit_exceeded_count: exceeded.length,
    credit_limit_exceeded_customers: exceeded.map((c) => ({
      name: c.full_name,
      balance: c.current_balance,
      limit: c.credit_limit,
    })),
    near_limit_customers: near.map((c) => ({
      name: c.full_name,
      balance: c.current_balance,
      limit: c.credit_limit,
    })),
    customer_balances: customers.map((c) => ({
      id: c.id,
      name: c.full_name,
      balance: c.current_balance,
      credit_limit: c.credit_limit,
      total_credit: c.total_credit,
      total_payments: c.total_payments,
    })),
  }
}

function deterministicChatbotAnswer(question, ctx) {
  const q = String(question || '').toLowerCase()
  for (const c of ctx.customer_balances) {
    const tokens = c.name.toLowerCase().split(/\s+/).filter((t) => t.length >= 3)
    const hit =
      q.includes(c.name.toLowerCase()) ||
      tokens.some((t) => new RegExp(`\\b${escapeRegex(t)}\\b`, 'i').test(q))
    if (hit) {
      return (
        `${c.name} ka current outstanding balance Rs. ${c.balance.toLocaleString('en-US')} hai ` +
        `(Total Credit: Rs. ${c.total_credit.toLocaleString('en-US')}, Total Payments: Rs. ${c.total_payments.toLocaleString('en-US')}, ` +
        `Credit Limit: Rs. ${c.credit_limit.toLocaleString('en-US')}).`
      )
    }
  }

  if ((q.includes('aaj') || q.includes('today')) && (q.includes('udhaar') || q.includes('udhar') || q.includes('credit'))) {
    return `Aaj total Rs. ${ctx.today_credit.toLocaleString('en-US')} ka udhaar diya gaya hai.`
  }
  if ((q.includes('aaj') || q.includes('today')) && (q.includes('payment') || q.includes('receive') || q.includes('wasool'))) {
    return `Aaj total Rs. ${ctx.today_payments.toLocaleString('en-US')} payments receive hui hain.`
  }
  if ((q.includes('month') || q.includes('mahina') || q.includes('mahine')) && (q.includes('credit') || q.includes('sales') || q.includes('udhaar'))) {
    return `Is month ki total credit sales Rs. ${ctx.monthly_credit.toLocaleString('en-US')} hain (Payments: Rs. ${ctx.monthly_payments.toLocaleString('en-US')}).`
  }
  if ((q.includes('sab se zyada') || q.includes('highest') || q.includes('top')) && (q.includes('payment') || q.includes('pay'))) {
    const tp = ctx.top_paying_customer
    return tp
      ? `Sab se zyada payments ${tp.name} ne ki hain (Rs. ${tp.total_payments.toLocaleString('en-US')}).`
      : 'Abhi tak koi payment record nahi hai.'
  }
  if ((q.includes('sab se zyada') || q.includes('highest') || q.includes('top')) && (q.includes('udhaar') || q.includes('udhar') || q.includes('balance'))) {
    const td = ctx.highest_outstanding_customer
    return td
      ? `Sab se zyada udhaar ${td.name} par hai: Rs. ${td.balance.toLocaleString('en-US')}.`
      : 'Kisi customer par outstanding balance nahi hai.'
  }
  if (q.includes('limit') || q.includes('exceed')) {
    const names = ctx.credit_limit_exceeded_customers.map((x) => x.name).join(', ') || 'None'
    return `Credit limit exceed karne wale customers: ${ctx.credit_limit_exceeded_count} (${names}).`
  }
  return (
    `AL JANNAT Store Summary — Total Outstanding: Rs. ${ctx.total_outstanding_balance.toLocaleString('en-US')}, ` +
    `Aaj ka Udhaar: Rs. ${ctx.today_credit.toLocaleString('en-US')}, Aaj ki Payments: Rs. ${ctx.today_payments.toLocaleString('en-US')}, ` +
    `Total Customers: ${ctx.total_customers}.`
  )
}

export async function answerBusinessChatbot(db, question) {
  const settings = getSettings()
  const ctx = await buildSafeDbContext(db)

  if (!settings.openai_configured) {
    const answer = deterministicChatbotAnswer(question, ctx)
    await logAi(db, 'chatbot', question, answer, 'deterministic-db', 'success')
    return { answer, mode: 'deterministic_db_only', facts_used: ctx }
  }

  const client = getClient(settings.OPENAI_API_KEY)
  const systemPrompt =
    'You are AL JANNAT Store AI Business Assistant. Answer in helpful Roman Urdu or English matching the user language. ' +
    'CRITICAL RULE: You may ONLY state numbers and customer facts present in the verified JSON database snapshot below. ' +
    'Never invent, estimate, or alter any financial figure.\n\n' +
    `VERIFIED DATABASE SNAPSHOT:\n${JSON.stringify(ctx)}`

  try {
    const resp = await client.chat.completions.create({
      model: settings.OPENAI_TEXT_MODEL,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: question },
      ],
    })
    const answer = String(resp.choices?.[0]?.message?.content || '').trim()
    await logAi(db, 'chatbot', question, answer, settings.OPENAI_TEXT_MODEL, 'success')
    return { answer, mode: 'openai_verified_db', facts_used: ctx }
  } catch {
    const answer = deterministicChatbotAnswer(question, ctx)
    await logAi(db, 'chatbot', question, answer, 'deterministic-db', 'fallback')
    return { answer, mode: 'deterministic_db_fallback', facts_used: ctx }
  }
}

export async function generateDailyBusinessReport(db) {
  const settings = getSettings()
  const ctx = await buildSafeDbContext(db)

  const { rows: recentTxs } = await db.query(
    `SELECT t.id, t.amount, c.full_name, c.credit_limit
     FROM transactions t
     JOIN customers c ON c.id = t.customer_id
     WHERE t.confirmation_status = 'confirmed' AND t.tx_type = 'credit'
     ORDER BY t.id DESC
     LIMIT 50`,
  )
  const unusual = []
  for (const t of recentTxs) {
    const limitVal = Number(t.credit_limit)
    if (limitVal > 0) {
      const ratio = Number(t.amount) / limitVal
      if (ratio >= 0.45) {
        unusual.push({
          tx_id: Number(t.id),
          customer: t.full_name,
          amount: Number(t.amount),
          pct_of_limit: Number((ratio * 100).toFixed(1)),
        })
      }
    }
  }

  const reportFacts = {
    date: nowKarachiParts().dateStr,
    daily_credit: ctx.today_credit,
    daily_payments: ctx.today_payments,
    outstanding_balance: ctx.total_outstanding_balance,
    top_customers: ctx.customer_balances
      .filter((c) => c.balance > 0)
      .sort((a, b) => b.balance - a.balance)
      .slice(0, 5),
    approaching_limits: [...ctx.near_limit_customers, ...ctx.credit_limit_exceeded_customers],
    unusual_activity: unusual.slice(0, 5),
  }

  const suggestedActions = []
  if (reportFacts.approaching_limits.length > 0) {
    suggestedActions.push(
      `Follow up with ${reportFacts.approaching_limits.length} customer(s) near or over credit limits before issuing more Udhaar.`,
    )
  }
  if (ctx.today_payments < ctx.today_credit) {
    suggestedActions.push(
      "Today's credit exceeded payments received; send polite reminders to top balances.",
    )
  }
  if (suggestedActions.length === 0) {
    suggestedActions.push(
      'Collection ratio is healthy today; continue regular monthly reminder schedule.',
    )
  }

  let narrative =
    `Daily Summary (${reportFacts.date}): Credit issued Rs. ${ctx.today_credit.toLocaleString('en-US')}, ` +
    `Payments collected Rs. ${ctx.today_payments.toLocaleString('en-US')}. Total Store Outstanding: Rs. ${ctx.total_outstanding_balance.toLocaleString('en-US')}.`
  let mode = 'deterministic_report'

  if (settings.openai_configured) {
    try {
      const client = getClient(settings.OPENAI_API_KEY)
      const resp = await client.chat.completions.create({
        model: settings.OPENAI_TEXT_MODEL,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content:
              'Write a concise 4-bullet executive daily business report for AL JANNAT Store using ONLY the verified JSON numbers. Do not invent any numbers.',
          },
          { role: 'user', content: JSON.stringify(reportFacts) },
        ],
      })
      const txt = String(resp.choices?.[0]?.message?.content || '').trim()
      if (txt) {
        narrative = txt
        mode = 'openai_executive_report'
      }
    } catch {
      // Fallback to deterministic narrative
    }
  }

  await logAi(db, 'daily_report', reportFacts.date, narrative, mode, 'success')
  return {
    ...reportFacts,
    suggested_actions: suggestedActions,
    narrative,
    mode,
  }
}

const SHOP_MANAGER_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_store_summary',
      description:
        'Get live AL JANNAT Store summary: total customers, total outstanding credit, today/monthly credit & payments, top outstanding & top paying customers, and near/over credit limit accounts.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_customer',
      description:
        'Search customers by full name, partial name, or phone number and return exact balances, credit limits, and lifetime totals.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Customer name (English, Roman Urdu, or Urdu) or phone number' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_customer_ledger',
      description: 'Fetch recent confirmed transactions for a specific customer ID.',
      parameters: {
        type: 'object',
        properties: {
          customer_id: { type: 'integer' },
          limit: { type: 'integer', default: 10 },
        },
        required: ['customer_id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_transactions',
      description: 'Search store transactions by keyword, customer name, or type (credit, payment, adjustment, reversal).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          tx_type: { type: 'string', enum: ['credit', 'payment', 'adjustment', 'reversal', ''] },
          limit: { type: 'integer', default: 10 },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_transaction_draft',
      description:
        'Prepare a credit (udhaar) or payment (jama/wasooli) confirmation preview. NEVER writes to database until owner clicks Approve & Save. Only call when customer, tx_type, and positive amount are known.',
      parameters: {
        type: 'object',
        properties: {
          customer_query: { type: 'string', description: 'Customer name or numeric ID' },
          tx_type: { type: 'string', enum: ['credit', 'payment'] },
          amount: { type: 'number', description: 'Positive amount in PKR' },
          description: { type: 'string', description: 'Items or note for this entry' },
        },
        required: ['customer_query', 'tx_type', 'amount'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_new_customer',
      description:
        'Prepare a new customer creation preview. Ask the owner for phone number if missing.',
      parameters: {
        type: 'object',
        properties: {
          full_name: { type: 'string' },
          phone_number: { type: 'string' },
          credit_limit: { type: 'number', default: 20000 },
        },
        required: ['full_name'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_daily_report',
      description: 'Get verified daily credit, payments, limit alerts, unusual spikes, and suggested actions.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
]

async function executeShopManagerTool(db, toolName, args = {}, state = {}) {
  if (toolName === 'get_store_summary') {
    return await buildSafeDbContext(db)
  }

  if (toolName === 'lookup_customer') {
    const q = String(args.query || '').trim()
    const mapped = URDU_NAME_ALIASES[q] || q
    const { rows } = await db.query(
      `SELECT * FROM customers WHERE full_name ILIKE $1 OR phone_number ILIKE $1 ORDER BY id ASC LIMIT 10`,
      [`%${mapped}%`],
    )
    if (rows.length > 0) {
      const out = []
      for (const c of rows) {
        out.push(await serializeCustomer(db, c))
      }
      return { count: out.length, customers: out }
    }
    const fuzzy = await resolveCustomerCandidates(db, q)
    return {
      count: fuzzy.candidates.length,
      customers: fuzzy.candidates,
      ambiguous: fuzzy.ambiguous_customer,
      note: fuzzy.match_note || undefined,
    }
  }

  if (toolName === 'get_customer_ledger') {
    const cid = Number(args.customer_id)
    const limit = Math.max(1, Math.min(25, Number(args.limit || 10)))
    const { rows: custRows } = await db.query(`SELECT * FROM customers WHERE id = $1`, [cid])
    if (!custRows[0]) return { error: 'Customer not found.' }
    const customer = await serializeCustomer(db, custRows[0])
    const { rows: txRows } = await db.query(
      `SELECT * FROM transactions WHERE customer_id = $1 AND confirmation_status = 'confirmed' ORDER BY tx_date DESC, id DESC LIMIT $2`,
      [cid, limit],
    )
    return {
      customer,
      transactions: txRows.map((t) => ({
        id: Number(t.id),
        tx_type: t.tx_type,
        amount: Number(t.amount),
        description: t.description,
        tx_date: toDateString(t.tx_date),
        tx_time: t.tx_time,
        entry_source: t.entry_source,
      })),
    }
  }

  if (toolName === 'search_transactions') {
    const q = String(args.query || '').trim()
    const txType = String(args.tx_type || '').trim()
    const limit = Math.max(1, Math.min(25, Number(args.limit || 10)))
    const conds = [`t.confirmation_status = 'confirmed'`]
    const params = []
    let idx = 1
    if (q) {
      conds.push(`(c.full_name ILIKE $${idx} OR t.description ILIKE $${idx})`)
      params.push(`%${q}%`)
      idx += 1
    }
    if (['credit', 'payment', 'adjustment', 'reversal'].includes(txType)) {
      conds.push(`t.tx_type = $${idx}`)
      params.push(txType)
      idx += 1
    }
    params.push(limit)
    const { rows } = await db.query(
      `SELECT t.id, t.tx_type, t.amount, t.description, t.tx_date, t.tx_time, c.full_name AS customer_name
       FROM transactions t
       LEFT JOIN customers c ON c.id = t.customer_id
       WHERE ${conds.join(' AND ')}
       ORDER BY t.tx_date DESC, t.id DESC
       LIMIT $${idx}`,
      params,
    )
    return {
      count: rows.length,
      transactions: rows.map((r) => ({
        id: Number(r.id),
        customer_name: r.customer_name,
        tx_type: r.tx_type,
        amount: Number(r.amount),
        description: r.description,
        tx_date: toDateString(r.tx_date),
      })),
    }
  }

  if (toolName === 'prepare_transaction_draft') {
    const rawQuery = String(args.customer_query || '').trim()
    const txType = args.tx_type
    const amount = Number(args.amount)
    const desc = String(args.description || '').trim() || `AI Manager ${txType} entry`

    if (!['credit', 'payment'].includes(txType)) {
      return { ok: false, error: 'Transaction type must be credit or payment. Please ask the owner to clarify.' }
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: false, error: 'Amount must be a positive PKR number. Please ask the owner for the exact amount.' }
    }

    let matched = null
    if (/^\d+$/.test(rawQuery)) {
      const { rows } = await db.query(`SELECT * FROM customers WHERE id = $1`, [Number(rawQuery)])
      if (rows[0]) matched = await serializeCustomer(db, rows[0])
    } else {
      const resolved = await resolveCustomerCandidates(db, rawQuery)
      if (resolved.ambiguous_customer) {
        return {
          ok: false,
          ambiguous_customers: resolved.candidates.map((c) => ({
            id: c.id,
            full_name: c.full_name,
            phone_number: c.phone_number,
          })),
          message: 'Multiple customers match this name. Ask the owner which specific customer they mean.',
        }
      }
      matched = resolved.matched_customer
    }

    if (!matched) {
      const draft = {
        intent: 'transaction_draft',
        tx_type: txType,
        amount,
        description: desc,
        customer_name_detected: rawQuery,
        matched_customer: null,
        new_customer_required: true,
        requires_confirmation: true,
        idempotency_key: `mgr-${crypto.randomBytes(6).toString('hex')}`,
      }
      await attachPendingCustomerSession(db, draft, `${rawQuery} ${txType} ${amount}`, 'roman_urdu')
      state.pendingAction = { type: 'new_customer_required', data: draft }
      return {
        ok: true,
        new_customer_required: true,
        customer_name: rawQuery,
        tx_type: txType,
        amount,
        note: 'Customer does not exist yet. Ask the owner for their mobile number to create the customer and preview the transaction.',
      }
    }

    const projectedBalance =
      txType === 'credit'
        ? Number((matched.current_balance + amount).toFixed(2))
        : Number((matched.current_balance - amount).toFixed(2))

    const draft = {
      intent: 'transaction_draft',
      tx_type: txType,
      amount,
      description: desc,
      customer_name_detected: matched.full_name,
      matched_customer: matched,
      projected_balance: projectedBalance,
      exceeds_limit: txType === 'credit' && projectedBalance > matched.credit_limit,
      requires_confirmation: true,
      idempotency_key: `mgr-${crypto.randomBytes(6).toString('hex')}`,
    }
    state.pendingAction = { type: 'transaction_draft', data: draft }
    return {
      ok: true,
      preview_ready: true,
      customer: matched.full_name,
      current_balance: matched.current_balance,
      credit_limit: matched.credit_limit,
      tx_type: txType,
      amount,
      projected_balance: projectedBalance,
      exceeds_limit: draft.exceeds_limit,
      note: 'Preview prepared. Remind the owner to review and click Approve & Save to update Neon.',
    }
  }

  if (toolName === 'prepare_new_customer') {
    const fullName = String(args.full_name || '').trim()
    const phone = String(args.phone_number || '').trim()
    const creditLimit = Number(args.credit_limit || 20000)
    if (!fullName) return { ok: false, error: 'Customer name is required.' }
    const draft = {
      intent: 'add_customer',
      full_name: fullName,
      phone_number: phone,
      credit_limit: Number.isFinite(creditLimit) && creditLimit >= 500 ? creditLimit : 20000,
      requires_confirmation: true,
    }
    state.pendingAction = { type: 'add_customer', data: draft }
    return {
      ok: true,
      preview_ready: true,
      full_name: draft.full_name,
      phone_number: phone || null,
      note: phone
        ? 'New customer preview ready for owner confirmation.'
        : 'Ask the owner to enter mobile number in the confirmation form.',
    }
  }

  if (toolName === 'get_daily_report') {
    return await generateDailyBusinessReport(db)
  }

  return { error: `Unknown tool: ${toolName}` }
}

function resolveContextCustomerFromHistory(history = [], customers = []) {
  for (let i = history.length - 1; i >= 0; i--) {
    const txt = String(history[i]?.text || history[i]?.content || '').toLowerCase()
    if (!txt) continue
    for (const c of customers) {
      const full = c.full_name.toLowerCase()
      const tokens = full.split(/\s+/).filter((t) => t.length >= 3)
      if (txt.includes(full) || tokens.some((t) => new RegExp(`\\b${escapeRegex(t)}\\b`, 'i').test(txt))) {
        return c
      }
    }
  }
  return null
}

function classifyAiStatusError(err) {
  const status = Number(err?.status || err?.response?.status || 0)
  const code = String(err?.code || err?.error?.code || '').toLowerCase()
  const msg = String(err?.message || '').toLowerCase()
  if (status === 429 || code.includes('insufficient_quota') || code.includes('credit_balance_exhausted') || msg.includes('429')) {
    return 'openai_quota_exceeded'
  }
  if (status === 401 || status === 403) return 'openai_auth_error'
  return 'openai_error'
}

export async function runShopManagerConversation(
  db,
  { message, history = [], language = 'auto' } = {},
) {
  const userMessage = String(message || '').trim()
  if (!userMessage) throw new HttpError(422, 'message is required.')

  const settings = getSettings()
  const cleanHistory = (Array.isArray(history) ? history : [])
    .slice(-10)
    .filter((m) => m && ['user', 'assistant'].includes(m.role) && String(m.text || m.content || '').trim())
    .map((m) => ({
      role: m.role,
      content: String(m.text || m.content).trim().slice(0, 1000),
    }))

  const systemPrompt =
    'You are the Conversational AI Shop Manager for AL JANNAT Store (Pakistani retail store, PKR currency, Asia/Karachi timezone).\n' +
    'You understand Urdu, Roman Urdu, English, and mixed-language natural speech seamlessly, including follow-up pronouns ("usne", "uska", "his", "woh").\n' +
    'RULES:\n' +
    '1. ALWAYS use the provided backend tools to read real Neon PostgreSQL customer, khata, credit, payment, ledger, and report data. NEVER invent numbers or customer names.\n' +
    '2. This database currently stores customers, credit (udhaar), payments, ledger transactions, and ML/daily reports. It does NOT yet store item-level inventory/stock or store operating expenses — if asked about stock/expenses/profit-loss, honestly explain what is tracked vs not tracked instead of guessing.\n' +
    '3. For any financial change (credit, payment, or adding a customer), call prepare_transaction_draft or prepare_new_customer. NEVER claim a transaction was saved before the owner clicks Approve & Save.\n' +
    '4. NEVER guess customer identity, amount, or credit-vs-payment if unclear — ask a short, friendly clarifying question.\n' +
    '5. Keep replies concise, warm, clear, and easy for a shop owner to read or listen to aloud (match the user’s language: Roman Urdu, Urdu, or English).'

  const toolsUsed = []
  const state = { pendingAction: null }

  if (settings.openai_configured) {
    try {
      const client = getClient(settings.OPENAI_API_KEY)
      const messages = [
        { role: 'system', content: systemPrompt },
        ...cleanHistory,
        { role: 'user', content: userMessage },
      ]

      for (let step = 0; step < 4; step++) {
        const resp = await client.chat.completions.create({
          model: settings.OPENAI_TEXT_MODEL,
          temperature: 0.2,
          messages,
          tools: SHOP_MANAGER_TOOLS,
          tool_choice: 'auto',
        })
        const choice = resp.choices?.[0]?.message
        if (!choice) break
        messages.push(choice)

        const toolCalls = choice.tool_calls || []
        if (toolCalls.length === 0) {
          const reply = String(choice.content || '').trim() || 'Done.'
          await logAi(db, 'shop_manager', userMessage, reply, settings.OPENAI_TEXT_MODEL, 'success')
          return {
            reply,
            mode: 'openai_tool_manager',
            ai_status: 'openai_ok',
            tools_used: toolsUsed,
            action: state.pendingAction,
            language,
          }
        }

        for (const tc of toolCalls) {
          const fnName = tc.function?.name
          let fnArgs = {}
          try {
            fnArgs = JSON.parse(tc.function?.arguments || '{}')
          } catch {
            fnArgs = {}
          }
          toolsUsed.push(fnName)
          const toolResult = await executeShopManagerTool(db, fnName, fnArgs, state)
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(toolResult),
          })
        }
      }
    } catch (err) {
      const aiStatus = classifyAiStatusError(err)
      await logAi(db, 'shop_manager', userMessage, String(err?.message || err), settings.OPENAI_TEXT_MODEL, aiStatus)
      return await buildShopManagerFallback(db, userMessage, cleanHistory, aiStatus, language)
    }
  }

  return await buildShopManagerFallback(db, userMessage, cleanHistory, 'openai_key_missing', language)
}

async function buildShopManagerFallback(db, userMessage, history, aiStatus, language) {
  const ctx = await buildSafeDbContext(db)
  const { rows: custRows } = await db.query(`SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC`)
  let resolvedCommand = userMessage

  // Resolve pronoun follow-ups ("usne", "uska", "his", "her") from conversation history
  const hasPronoun = /\b(usne|uska|uski|uske|unho|unhon|woh|his|her|him|them)\b/i.test(userMessage)
  if (hasPronoun) {
    const prevCust = resolveContextCustomerFromHistory(history, custRows)
    if (prevCust) {
      resolvedCommand = `${prevCust.full_name} ${userMessage}`
    }
  }

  const parsed = await extractTransactionFromText(db, resolvedCommand, {
    source: 'voice',
    outputLanguage: language === 'auto' ? 'roman_urdu' : language,
    preloadedCustomers: custRows,
  })

  if (parsed.intent === 'transaction_draft' && parsed.amount && !parsed.ambiguous) {
    const cName = parsed.matched_customer?.full_name || parsed.customer_name_detected || 'Customer'
    const typeText = parsed.tx_type === 'payment' ? 'Payment' : 'Udhaar (Credit)'
    return {
      reply: `${cName} ke liye Rs. ${Number(parsed.amount).toLocaleString('en-US')} ka ${typeText} preview tayyar hai. Meherbani farma kar niche Approve & Save dabayein.`,
      mode: 'shop_manager_fallback',
      ai_status: aiStatus,
      tools_used: ['extractTransactionFromText'],
      action: {
        type: parsed.new_customer_required ? 'new_customer_required' : 'transaction_draft',
        data: parsed,
      },
      language,
    }
  }

  if (parsed.intent === 'add_customer' && parsed.customer_name_detected) {
    return {
      reply: `Naya customer "${parsed.customer_name_detected}" add karne ke liye form tayyar hai. Mobile number verify karke save karein.`,
      mode: 'shop_manager_fallback',
      ai_status: aiStatus,
      tools_used: ['prepare_new_customer'],
      action: { type: 'add_customer', data: parsed },
      language,
    }
  }

  const qLower = userMessage.toLowerCase()
  if (/\b(inventory|stock|expenses?|profit|loss|purchase|purchases)\b/i.test(qLower)) {
    return {
      reply:
        'AL JANNAT Store Smart Khaata database abhi customer udhaar, payments, balances, aur credit risk reports track karta hai. Item-level stock/inventory ya store expenses is database mein maujood nahi hain.',
      mode: 'shop_manager_fallback',
      ai_status: aiStatus,
      tools_used: ['buildSafeDbContext'],
      action: null,
      language,
    }
  }

  if (parsed.intent === 'balance_query' && parsed.matched_customer) {
    const answer = deterministicChatbotAnswer(parsed.matched_customer.full_name, ctx)
    return {
      reply: parsed.match_note ? `${answer}\n(${parsed.match_note})` : answer,
      mode: 'shop_manager_fallback',
      ai_status: aiStatus,
      tools_used: ['resolveCustomerCandidates', 'buildSafeDbContext'],
      action: null,
      language,
    }
  }

  if (parsed.intent === 'balance_query' && parsed.ambiguous_customer && parsed.candidate_customers?.length) {
    return {
      reply: `Multiple matches found: ${parsed.candidate_customers.map((c) => `${c.full_name} (Rs. ${c.current_balance.toLocaleString('en-US')})`).join(', ')}. Kis customer ki baat ho rahi hai?`,
      mode: 'shop_manager_fallback',
      ai_status: aiStatus,
      tools_used: ['resolveCustomerCandidates'],
      action: null,
      language,
    }
  }

  const answer = deterministicChatbotAnswer(resolvedCommand, ctx)
  return {
    reply: answer,
    mode: 'shop_manager_fallback',
    ai_status: aiStatus,
    tools_used: ['buildSafeDbContext'],
    action: null,
    language,
  }
}
