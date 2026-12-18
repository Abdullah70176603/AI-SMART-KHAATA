/**
 * Pure voice-recognition fallback orchestrator:
 * 1. Tries primary OpenAI STT (/api/ai/transcribe-voice).
 * 2. On HTTP 429, 503, 504, or request timeout, automatically falls back to
 *    browser-captured SpeechRecognition transcript and parses it via /api/ai/parse-text.
 */

export function getSpeechRecognitionLang(voiceLanguage) {
  const mode = String(voiceLanguage || 'roman_urdu').toLowerCase()
  if (mode === 'urdu') return 'ur-PK'
  return 'en-PK'
}

export function shouldFallbackToBrowserSpeech(err) {
  const status = Number(err?.response?.status || err?.status || 0)
  if ([429, 503, 504].includes(status)) return true
  const msg = String(err?.message || '').toLowerCase()
  return err?.code === 'ECONNABORTED' || msg.includes('timeout') || msg.includes('network error')
}

export async function processVoiceWithFallback({
  audioBlob,
  filename = 'voice-entry.webm',
  voiceLanguage = 'roman_urdu',
  browserTranscript = '',
  uploadStt,
  parseText,
}) {
  const fallbackText = String(browserTranscript || '').trim()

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
      const parsed = await parseText(transcript, voiceLanguage)
      return {
        source: 'openai_stt',
        transcript: parsed.formatted_transcript || transcript,
        sttLatencyMs: stt_latency_ms || null,
        draft: parsed,
        fallbackNote: '',
      }
    }
    throw new Error('Speech was unclear or silent. Please try speaking again.')
  } catch (err) {
    if (!shouldFallbackToBrowserSpeech(err)) {
      throw err
    }

    const status = Number(err?.response?.status || err?.status || 0)
    const reasonTag = status ? `HTTP ${status}` : 'timeout'

    if (!fallbackText) {
      const detail = err?.response?.data?.detail || err?.message || reasonTag
      const e = new Error(
        `${detail} Browser speech recognition did not capture speech (use Chrome/Edge mic or type your command in the box).`,
      )
      e.noTranscript = true
      throw e
    }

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
      fallbackNote: `OpenAI STT unavailable (${reasonTag}) — recognized via Browser Speech Recognition.`,
    }
  }
}
