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
  'شہیر': 'shahmeer',
  'عاقب': 'aqib',
  'عمار': 'ammar',
  'حسن': 'hassan',
  'صالح': 'saleh',
  'علی': 'ali',
  'احمد': 'ahmed',
}

function normalizeDigits(text) {
  return String(text || '')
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

export async function matchCustomer(db, nameHint, preloadedCustomers = null) {
  if (!nameHint) return null
  const rawHint = String(nameHint).trim()
  const hint = (URDU_NAME_ALIASES[rawHint] || rawHint).toLowerCase()
  const customers = preloadedCustomers
    ? preloadedCustomers
    : (await db.query(`SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC`)).rows
  for (const c of customers) {
    const full = c.full_name.toLowerCase()
    const tokens = full.split(/\s+/)
    if (full === hint || tokens.includes(hint)) {
      const totals = await computeCustomerTotals(db, c.id)
      return {
        id: Number(c.id),
        full_name: c.full_name,
        phone_number: c.phone_number,
        current_balance: totals.current_balance,
        credit_limit: Number(c.credit_limit),
      }
    }
  }
  return null
}

export async function ruleParseCommand(db, text, preloadedCustomers = null) {
  const raw = String(text || '').trim()
  const normText = normalizeDigits(raw)
  let lower = normText.toLowerCase()
  for (const [urduName, romanName] of Object.entries(URDU_NAME_ALIASES)) {
    if (normText.includes(urduName)) {
      lower = `${lower} ${romanName}`
    }
  }

  const amtMatch = lower.match(/(?:rs\.?|pkr|rupay|rupees|روپے)?\s*([\d,]+(?:\.\d{1,2})?)/)
  const amount = amtMatch ? Number(amtMatch[1].replace(/,/g, '')) : null

  const customers = preloadedCustomers
    ? preloadedCustomers
    : (await db.query(`SELECT id, full_name, phone_number, credit_limit FROM customers ORDER BY id ASC`)).rows
  let matched = null
  for (const c of customers) {
    const fullLower = c.full_name.toLowerCase()
    const tokens = fullLower.split(/\s+/).filter((t) => t.length >= 2)
    const fullRe = new RegExp(`\\b${escapeRegex(fullLower)}\\b`, 'i')
    const tokenHit = tokens.some((t) => new RegExp(`\\b${escapeRegex(t)}\\b`, 'i').test(lower))
    if (fullRe.test(lower) || tokenHit) {
      const totals = await computeCustomerTotals(db, c.id)
      matched = {
        id: Number(c.id),
        full_name: c.full_name,
        phone_number: c.phone_number,
        current_balance: totals.current_balance,
        credit_limit: Number(c.credit_limit),
      }
      break
    }
  }

  let detectedName = matched ? matched.full_name : null
  if (!detectedName) {
    const nameHint = raw.match(
      /^\s*([A-Za-z\u0600-\u06FF]+(?:\s+[A-Za-z\u0600-\u06FF]+)?)\s+(?:ka|ke|ki|ne|کا|کے|کی|نے)\b/i,
    )
    if (nameHint) {
      detectedName = nameHint[1].trim()
    } else {
      const engHint = raw.match(
        /\b(?:to|for)\s+([A-Za-z][A-Za-z\s'-]{1,40}?)(?:'s)?\s+(?:account|khata)\b/i,
      )
      if (engHint) detectedName = engHint[1].trim()
    }
  }

  const hasCreditWord =
    /\b(udhaar|udhar|credit|add|borrow|khata)\b/i.test(lower) ||
    ['ادھار', 'شامل'].some((w) => lower.includes(w))
  const hasPaymentWord =
    /\b(payment|pay|paid|diye|diya|wapas|jama|receive|received|clear|di hain|kar di)\b/i.test(lower) ||
    ['پیمنٹ', 'دیے', 'دیا', 'جمع', 'واپس'].some((w) => lower.includes(w))

  let isBalanceQuery =
    (/\b(balance|batao|kitna|hisaab|total)\b/i.test(lower) ||
      ['بیلنس', 'حساب', 'کتنا', 'بتاؤ'].some((w) => lower.includes(w))) &&
    !(hasCreditWord || hasPaymentWord)

  if (
    (/\b(balance|batao|kitna)\b/i.test(lower) ||
      ['بیلنس', 'کتنا', 'بتاؤ'].some((w) => lower.includes(w))) &&
    amount === null
  ) {
    isBalanceQuery = true
  }

  if (isBalanceQuery) {
    return {
      intent: 'balance_query',
      tx_type: null,
      amount: null,
      customer_name_detected: detectedName,
      matched_customer: matched,
      description: raw,
      requires_confirmation: false,
      mode: 'fast_local_rule',
    }
  }

  const explicitCredit = /\b(udhaar|udhar|credit)\b/i.test(lower) || lower.includes('ادھار')
  const txType = hasPaymentWord && !explicitCredit ? 'payment' : 'credit'

  return {
    intent: 'transaction_draft',
    tx_type: txType,
    amount,
    customer_name_detected: detectedName,
    matched_customer: matched,
    description: raw,
    requires_confirmation: true,
    mode: 'fast_local_rule',
  }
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
    localParsed.customer_name_detected !== null &&
    (localParsed.matched_customer !== null || localParsed.intent === 'transaction_draft') &&
    (localParsed.amount !== null || localParsed.intent === 'balance_query')

  if (!settings.openai_configured || clearlyResolvedLocally) {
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
    '{"intent": "transaction_draft" | "balance_query", ' +
    '"tx_type": "credit" | "payment" | null, ' +
    '"customer_name": string | null, ' +
    '"amount": number | null, ' +
    '"description": string, ' +
    '"formatted_transcript": string}. ' +
    'Always extract the customer_name spoken/written in the command even if they are a brand-new customer not in Known customers yet. ' +
    "Words like udhaar/udhar/credit/add mean tx_type='credit'. " +
    "Words like payment/diye/jama/paid/receive mean tx_type='payment'. " +
    "Questions asking balance/kitna udhaar mean intent='balance_query'."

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
    const result = {
      intent: data.intent || 'transaction_draft',
      tx_type: data.tx_type ?? null,
      amount: data.amount !== null && data.amount !== undefined ? Number(data.amount) : null,
      customer_name_detected: detectedName,
      matched_customer: matched,
      description: data.description || text,
      formatted_transcript: data.formatted_transcript || text,
      requires_confirmation: data.intent !== 'balance_query',
      mode: 'openai',
    }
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
    localParsed.openai_fallback_reason = String(err?.message || err).slice(0, 200)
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

async function callOpenAISttDirect({ apiKey, audioBuffer, filename, mimeType, model, language, prompt }) {
  const form = new FormData()
  const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm'
  form.append('file', new Blob([audioBuffer], { type: cleanMime }), filename || 'voice.webm')
  form.append('model', model)
  if (language) form.append('language', language)
  if (prompt) form.append('prompt', prompt)

  const resp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(14000),
  })
  const textBody = await resp.text()
  if (!resp.ok) {
    let errMsg = `OpenAI STT HTTP ${resp.status}`
    try {
      const parsed = JSON.parse(textBody)
      if (parsed?.error?.message) errMsg = `${resp.status} ${parsed.error.message}`
    } catch {
      if (textBody) errMsg = `${resp.status} ${textBody.slice(0, 200)}`
    }
    const err = new Error(errMsg)
    err.status = resp.status
    throw err
  }
  const parsed = JSON.parse(textBody || '{}')
  return String(parsed.text || '').trim()
}

async function runStt(db, audioBuffer, filename, outputLanguage = 'roman_urdu', mimeType = 'audio/webm') {
  const settings = getSettings()
  if (!settings.openai_configured) {
    throw new HttpError(
      503,
      'OPENAI_API_KEY is not configured in environment variables. Add OPENAI_API_KEY to enable Voice STT or use AI Text Entry.',
    )
  }
  if (!audioBuffer || audioBuffer.length < 100) {
    throw new HttpError(400, 'Audio recording is empty or too short.')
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

  let sttLanguage
  let sttPrompt
  if (langMode === 'english') {
    sttLanguage = 'en'
    sttPrompt = `English retail khata command. Customers: ${namesHint}.`
  } else if (langMode === 'urdu') {
    sttLanguage = 'ur'
    sttPrompt = `اردو کھاتہ کمانڈ۔ کسٹمرز: ${namesHint}۔`
  } else {
    sttPrompt = `Roman Urdu only (Latin alphabet). Customers: ${namesHint}.`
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
      try {
        transcript = await callOpenAISttDirect({
          apiKey: settings.OPENAI_API_KEY,
          audioBuffer,
          filename,
          mimeType,
          model: sttModel,
          language: sttLanguage,
          prompt: sttPrompt,
        })
      } catch (primaryErr) {
        const status = Number(primaryErr?.status || 0)
        if (status === 401 || status === 403) {
          throw new HttpError(
            503,
            'OpenAI API authentication failed. Please verify OPENAI_API_KEY in Vercel environment variables.',
          )
        }
        if (status === 429) {
          throw new HttpError(
            429,
            'OpenAI STT rate limit or quota exceeded. Please retry shortly or use AI Text Entry.',
          )
        }
        if (primaryErr?.name === 'TimeoutError' || primaryErr?.name === 'AbortError') {
          throw new HttpError(
            504,
            'Speech-to-text upstream timed out. Please speak a shorter command or use AI Text Entry.',
          )
        }
        // Single fast fallback to whisper-1 only on model/server incompatibility (never after timeout/auth/429)
        if (sttModel !== 'whisper-1') {
          transcript = await callOpenAISttDirect({
            apiKey: settings.OPENAI_API_KEY,
            audioBuffer,
            filename,
            mimeType,
            model: 'whisper-1',
            language: sttLanguage,
            prompt: sttPrompt,
          })
        } else {
          throw primaryErr
        }
      }
    }
  } catch (err) {
    await logAi(db, 'voice', filename || 'audio', String(err?.message || err), sttModel, 'failed')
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
    (fast.matched_customer !== null || fast.customer_name_detected !== null) &&
    (fast.amount !== null || fast.intent === 'balance_query')

  if (resolvedLocally) {
    fast.transcript = transcript
    fast.output_language = langMode
    fast.latency_ms = sttMs
    fast.mode = 'stt_fast_local_extract'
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
      "Today's credit exceeded payments received; send polite WhatsApp reminders to top balances.",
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
