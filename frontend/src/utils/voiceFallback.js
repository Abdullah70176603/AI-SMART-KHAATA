/**
 * Voice recognition lifecycle accumulator & OpenAI-to-Browser fallback orchestrator:
 * 1. Accumulates partial and final SpeechRecognition transcripts across browser auto-restarts
 *    so long speech (10–20s+) and brief pauses never lose earlier or trailing words.
 * 2. Tries primary OpenAI STT (/api/ai/transcribe-voice) whenever available.
 * 3. On HTTP 429, 503, 504, timeout, or network error (or active 429 quota cooldown),
 *    automatically falls back to the browser-captured transcript and parses it via /api/ai/parse-text.
 */

const FATAL_SPEECH_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'bad-grammar',
  'language-not-supported',
])

export function getSpeechRecognitionLang(voiceLanguage) {
  const mode = String(voiceLanguage || 'roman_urdu').toLowerCase()
  if (mode === 'english') return 'en-PK'
  // Spoken Roman Urdu is spoken Urdu; iOS Safari & Android Chrome require 'ur-PK'
  // (using 'en-PK' forces English acoustic models and garbles Urdu words like khate/hazaar/udhaar).
  return 'ur-PK'
}

export function detectMobileDeviceInfo(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const s = String(ua || '')
  const isIos = /iPhone|iPad|iPod/i.test(s)
  const isAndroid = /Android/i.test(s)
  const isSafari = /Safari/i.test(s) && !/Chrome|CriOS|FxiOS|EdgiOS/i.test(s)
  const isChrome = /Chrome|CriOS/i.test(s)
  const deviceLabel = isIos
    ? isSafari
      ? 'iPhone Safari'
      : 'iOS Browser'
    : isAndroid
      ? isChrome
        ? 'Android Chrome'
        : 'Android Browser'
      : 'Desktop Browser'
  return {
    deviceLabel,
    isMobile: isIos || isAndroid,
    isIosSafari: isIos && isSafari,
    isAndroidChrome: isAndroid && isChrome,
  }
}

export function shouldRestartSpeechRecognition(errorCode, userStopped = false) {
  if (userStopped) return false
  const code = String(errorCode || '').toLowerCase()
  if (!code) return true
  if (FATAL_SPEECH_ERRORS.has(code)) return false
  if (code === 'aborted') return false
  // Transient codes like 'no-speech' or brief 'network' interruptions should auto-resume
  return true
}

export function isQuotaExhaustedError(err) {
  const status = Number(err?.response?.status || err?.status || 0)
  if (status !== 429) return false
  const detail = String(err?.response?.data?.detail || err?.message || '').toLowerCase()
  return (
    detail.includes('credit_balance_exhausted') ||
    detail.includes('insufficient_quota') ||
    detail.includes('no credits remaining')
  )
}

export function shouldFallbackToBrowserSpeech(err) {
  const status = Number(err?.response?.status || err?.status || 0)
  if ([429, 503, 504].includes(status)) return true
  const msg = String(err?.message || '').toLowerCase()
  return (
    err?.code === 'ECONNABORTED' ||
    err?.code === 'ERR_CANCELED' ||
    err?.name === 'CanceledError' ||
    err?.name === 'AbortError' ||
    msg.includes('timeout') ||
    msg.includes('aborted') ||
    msg.includes('canceled') ||
    msg.includes('network error')
  )
}

function appendUniqueSegment(baseText, nextSegment) {
  const base = String(baseText || '').trim()
  const next = String(nextSegment || '').trim()
  if (!next) return base
  if (!base) return next
  const lowerBase = base.toLowerCase()
  const lowerNext = next.toLowerCase()
  if (lowerBase.endsWith(lowerNext) || (lowerNext.length >= 6 && lowerBase.includes(lowerNext))) {
    return base
  }
  // Android Chrome cumulative results often resend the full prefix in the new segment
  if (lowerNext.startsWith(lowerBase)) {
    return next
  }
  // Deduplicate word-level boundary overlap across mobile SpeechRecognition restarts
  const baseWords = base.split(/\s+/)
  const nextWords = next.split(/\s+/)
  const maxOverlap = Math.min(baseWords.length, nextWords.length, 6)
  for (let k = maxOverlap; k >= 1; k--) {
    const tail = baseWords.slice(-k).join(' ').toLowerCase()
    const head = nextWords.slice(0, k).join(' ').toLowerCase()
    if (tail === head) {
      return [...baseWords, ...nextWords.slice(k)].join(' ').trim()
    }
  }
  return `${base} ${next}`.replace(/\s+/g, ' ').trim()
}

/**
 * Accumulates SpeechRecognition results across multiple auto-restarted sessions
 * without overwriting previously finalized words or trusting incomplete interim duplicates.
 */
export function createSpeechAccumulator() {
  let committed = ''
  let sessionFinal = ''
  let sessionInterim = ''

  return {
    reset() {
      committed = ''
      sessionFinal = ''
      sessionInterim = ''
    },
    handleResultEvent(results) {
      let nextFinal = ''
      let nextInterim = ''
      const len = results?.length || 0
      for (let i = 0; i < len; i++) {
        const res = results[i]
        const piece = String(res?.[0]?.transcript || '').trim()
        if (!piece) continue
        if (res.isFinal) {
          nextFinal = appendUniqueSegment(nextFinal, piece)
        } else {
          nextInterim = appendUniqueSegment(nextInterim, piece)
        }
      }
      if (nextFinal) sessionFinal = nextFinal
      sessionInterim = nextInterim
      return this.getFullTranscript()
    },
    commitSession() {
      if (sessionFinal) {
        committed = appendUniqueSegment(committed, sessionFinal)
        sessionFinal = ''
      }
      if (sessionInterim) {
        // Preserve trailing interim words if the browser ended the session before marking isFinal
        committed = appendUniqueSegment(committed, sessionInterim)
        sessionInterim = ''
      }
      return committed
    },
    getFinalTranscript() {
      let text = committed
      if (sessionFinal) text = appendUniqueSegment(text, sessionFinal)
      return text.trim()
    },
    getFullTranscript() {
      let text = committed
      if (sessionFinal) text = appendUniqueSegment(text, sessionFinal)
      if (sessionInterim) text = appendUniqueSegment(text, sessionInterim)
      return text.trim()
    },
  }
}

export async function processVoiceWithFallback({
  audioBlob,
  filename = 'voice-entry.webm',
  voiceLanguage = 'roman_urdu',
  browserTranscript = '',
  skipOpenAiStt = false,
  preferBrowserTranscript = true,
  onQuotaExhausted,
  uploadStt,
  parseText,
}) {
  const fallbackText = String(browserTranscript || '').trim()
  const useBrowserImmediately =
    Boolean(fallbackText) && (skipOpenAiStt || preferBrowserTranscript)

  if (useBrowserImmediately) {
    try {
      const parsed = await parseText(fallbackText, voiceLanguage)
      const finalTranscript = parsed.formatted_transcript || fallbackText
      return {
        source: 'browser_speech_immediate',
        transcript: finalTranscript,
        sttLatencyMs: null,
        draft: {
          ...parsed,
          transcript: finalTranscript,
          output_language: voiceLanguage,
        },
        fallbackNote: '',
      }
    } catch (parseErr) {
      parseErr.capturedTranscript = fallbackText
      parseErr.stage = 'parsing'
      throw parseErr
    }
  }

  if (skipOpenAiStt) {
    const e = new Error(
      'OpenAI STT quota is exhausted (HTTP 429) and browser speech recognition did not capture speech. Use Chrome/Edge mic or type your command in the box.',
    )
    e.noTranscript = true
    e.stage = 'transcription'
    throw e
  }

  try {
    const sttData = await uploadStt(audioBlob, filename, voiceLanguage)
    const { transcript, stt_latency_ms, needs_llm_extraction, draft } = sttData
    if (!needs_llm_extraction && draft) {
      return {
        source: 'openai_stt',
        transcript: transcript || draft.transcript || '',
        sttLatencyMs: stt_latency_ms || null,
        draft,
        fallbackNote: '',
      }
    }
    if (transcript) {
      try {
        const parsed = await parseText(transcript, voiceLanguage)
        return {
          source: 'openai_stt',
          transcript: parsed.formatted_transcript || transcript,
          sttLatencyMs: stt_latency_ms || null,
          draft: parsed,
          fallbackNote: '',
        }
      } catch (parseErr) {
        parseErr.capturedTranscript = transcript
        parseErr.stage = 'parsing'
        throw parseErr
      }
    }
    const emptyErr = new Error('Speech was unclear or silent. Please try speaking again.')
    emptyErr.stage = 'transcription'
    throw emptyErr
  } catch (err) {
    if (err?.stage === 'parsing') throw err

    if (!shouldFallbackToBrowserSpeech(err)) {
      if (fallbackText) err.capturedTranscript = fallbackText
      err.stage = 'transcription'
      throw err
    }

    if (isQuotaExhaustedError(err) && typeof onQuotaExhausted === 'function') {
      onQuotaExhausted(err)
    }

    const status = Number(err?.response?.status || err?.status || 0)
    const reasonTag = status ? `HTTP ${status}` : 'timeout'

    if (!fallbackText) {
      const detail = isQuotaExhaustedError(err)
        ? 'OpenAI voice credits are exhausted.'
        : err?.response?.data?.detail || err?.message || reasonTag
      const e = new Error(
        `${detail} Browser speech recognition did not capture speech — please tap Record Voice and speak again, or type your command above.`,
      )
      e.noTranscript = true
      e.stage = 'transcription'
      throw e
    }

    try {
      const parsed = await parseText(fallbackText, voiceLanguage)
      const finalTranscript = parsed.formatted_transcript || fallbackText
      return {
        source: 'browser_speech_fallback',
        transcript: finalTranscript,
        sttLatencyMs: null,
        draft: {
          ...parsed,
          transcript: finalTranscript,
          output_language: voiceLanguage,
        },
        fallbackNote: '',
      }
    } catch (parseErr) {
      parseErr.capturedTranscript = fallbackText
      parseErr.stage = 'parsing'
      throw parseErr
    }
  }
}
