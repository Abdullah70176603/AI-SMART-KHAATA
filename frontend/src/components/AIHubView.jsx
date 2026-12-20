import React, { useState, useRef, useEffect } from 'react'
import {
  Mic,
  Square,
  Upload,
  Send,
  Bot,
  FileText,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'
import {
  createSpeechAccumulator,
  detectMobileDeviceInfo,
  getSpeechRecognitionLang,
  processVoiceWithFallback,
  shouldRestartSpeechRecognition,
} from '../utils/voiceFallback'
import CustomerCombobox from './CustomerCombobox'

const SAMPLE_PROMPTS = [
  'Shahmeer ka 500 ka udhaar add karo.',
  'Ali ne 2000 diye hain.',
  'Ahmed ka total balance batao.',
]

const CHAT_QUICK_QUESTIONS = [
  'Aaj kitna udhaar diya?',
  'Aaj kitni payments receive hui?',
  'Total outstanding balance kitna hai?',
  'Kis customer ka sab se zyada udhaar hai?',
  'Shahmeer ka balance kitna hai?',
  'Kitne customers ki credit limit exceed ho rahi hai?',
]

export default function AIHubView({ customers, health, onRefresh }) {
  // Text & Voice & Receipt Draft Preview (Never auto-confirmed!)
  const [command, setCommand] = useState('')
  const [draft, setDraft] = useState(null)
  const [draftCustomerId, setDraftCustomerId] = useState('')
  const [draftType, setDraftType] = useState('credit')
  const [draftAmount, setDraftAmount] = useState('')
  const [draftDesc, setDraftDesc] = useState('')
  const [sendWhatsapp, setSendWhatsapp] = useState(true)
  const [aiError, setAiError] = useState('')
  const [aiSuccess, setAiSuccess] = useState('')
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [textBusy, setTextBusy] = useState(false)
  const [receiptBusy, setReceiptBusy] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [balanceReply, setBalanceReply] = useState(null)
  const [actionResult, setActionResult] = useState(null)
  const [addCustomerDraft, setAddCustomerDraft] = useState(null)
  const [unclearIntentInfo, setUnclearIntentInfo] = useState(null)

  // Voice recording & fast incremental pipeline (OpenAI primary + Browser Speech fallback)
  const [recording, setRecording] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [processingStage, setProcessingStage] = useState('')
  const [sttNotice, setSttNotice] = useState('')
  const [voiceLanguage, setVoiceLanguage] = useState('roman_urdu')
  const [recognizedText, setRecognizedText] = useState('')
  const [liveInterimText, setLiveInterimText] = useState('')
  const [sttLatencyMs, setSttLatencyMs] = useState(null)
  const [voiceDiagnostics, setVoiceDiagnostics] = useState(null)
  const isVoiceDebugMode = Boolean(
    import.meta.env.DEV ||
      (typeof window !== 'undefined' && window.location.search.includes('debugVoice=1')),
  )
  const mediaRecorderRef = useRef(null)
  const micStreamRef = useRef(null)
  const speechRecRef = useRef(null)
  const speechAccRef = useRef(createSpeechAccumulator())
  const speechRestartTimerRef = useRef(null)
  const speechStartingRef = useRef(false)
  const speechCanRestartRef = useRef(true)
  const speechLangOverrideRef = useRef(null)
  const speechEndResolveRef = useRef(null)
  const recorderStopResolveRef = useRef(null)
  const userStoppedRef = useRef(true)
  const recordingActiveRef = useRef(false)
  const preferredMimeRef = useRef(null)
  const openAiSttCooldownUntilRef = useRef(
    (() => {
      try {
        return Number(sessionStorage.getItem('aj_openai_stt_cooldown_until') || 0)
      } catch {
        return 0
      }
    })(),
  )
  const sttNoticeTimerRef = useRef(null)
  const timerRef = useRef(null)
  const chunksRef = useRef([])
  const inFlightVoiceRef = useRef(false)

  useEffect(() => {
    return () => {
      userStoppedRef.current = true
      recordingActiveRef.current = false
      if (timerRef.current) clearInterval(timerRef.current)
      if (sttNoticeTimerRef.current) clearTimeout(sttNoticeTimerRef.current)
      if (speechRestartTimerRef.current) clearTimeout(speechRestartTimerRef.current)
      try {
        speechRecRef.current?.stop()
      } catch {
        // Ignore
      }
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop()
        }
      } catch {
        // Ignore
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop())
        micStreamRef.current = null
      }
    }
  }, [])

  // Conversational AI Shop Manager
  const [chatInput, setChatInput] = useState('')
  const [chatHistory, setChatHistory] = useState([
    {
      role: 'assistant',
      text: 'Assalam-o-Alaikum! Main AL JANNAT Store ka Conversational AI Shop Manager hoon. Aaj ke udhaar, payments, customers, ya kisi bhi random sawal ko Urdu, Roman Urdu, ya English mein poochiye — ya bol kar entry banayein.',
      mode: 'system',
    },
  ])
  const [chatLoading, setChatLoading] = useState(false)
  const [autoSpeakReply, setAutoSpeakReply] = useState(true)
  const [mgrListening, setMgrListening] = useState(false)
  const mgrRecRef = useRef(null)
  const mgrAccRef = useRef(createSpeechAccumulator())
  const mgrStoppedRef = useRef(true)

  // Voice pending new-customer session
  const [pendingVoiceSession, setPendingVoiceSession] = useState(null)
  const [newVoicePhone, setNewVoicePhone] = useState('')

  // Daily report
  const [report, setReport] = useState(null)
  const [reportLoading, setReportLoading] = useState(false)

  const populateDraft = (resData, source) => {
    setActionResult(null)
    setAddCustomerDraft(null)
    setUnclearIntentInfo(null)

    if (resData.intent === 'unclear_intent') {
      setPendingVoiceSession(null)
      setDraft(null)
      setBalanceReply(null)
      setUnclearIntentInfo(resData)
      return
    }

    if (resData.intent === 'store_query') {
      setBalanceReply(
        resData.action_data?.summary_text ||
          'Store summary loaded from live database.',
      )
      setPendingVoiceSession(null)
      setDraft(null)
      return
    }

    if (resData.intent === 'balance_query') {
      const cust = resData.matched_customer
      const cands = resData.candidate_customers || []
      setBalanceReply(
        cust
          ? `${cust.full_name} ka current outstanding balance ${formatPKR(cust.current_balance)} hai (Limit: ${formatPKR(cust.credit_limit)}).`
          : resData.ambiguous_customer && cands.length > 0
          ? `Multiple matches: ${cands.map((c) => `${c.full_name} (${formatPKR(c.current_balance)})`).join(' • ')}`
          : resData.customer_name_detected
          ? `Customer "${resData.customer_name_detected}" database mein maujood nahi hai.`
          : 'Customer identify nahi ho saka. Kripya full name likhen.',
      )
      setPendingVoiceSession(null)
      setDraft(null)
      return
    }
    setBalanceReply(null)

    if (['outstanding_summary', 'search_customer', 'search_transactions', 'ledger_report'].includes(resData.intent)) {
      setPendingVoiceSession(null)
      setDraft(null)
      setActionResult(resData)
      setAiSuccess(
        resData.intent === 'outstanding_summary'
          ? 'Loaded live outstanding balances from Neon database.'
          : resData.intent === 'search_customer'
          ? `Found ${resData.action_data?.count ?? 0} matching customer(s).`
          : resData.intent === 'search_transactions'
          ? `Found ${resData.action_data?.count ?? 0} matching transaction(s).`
          : 'Generated live customer ledger report.',
      )
      return
    }

    if (resData.intent === 'add_customer') {
      setPendingVoiceSession(null)
      setDraft(null)
      setAddCustomerDraft({
        full_name: resData.customer_name_detected || '',
        phone_number: resData.phone_number_detected || '',
        credit_limit: '20000',
        existing_match: resData.matched_customer || null,
      })
      return
    }

    if (source === 'voice' && resData.new_customer_required && resData.pending_session_token) {
      setPendingVoiceSession({ ...resData, source })
      setNewVoicePhone('')
      setDraft(null)
      return
    }

    setPendingVoiceSession(null)
    setDraft({
      ...resData,
      source,
      idempotency_key: resData.idempotency_key || `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    })
    setDraftCustomerId(resData.matched_customer?.id ? String(resData.matched_customer.id) : '')
    setDraftType(resData.ambiguous ? '' : resData.tx_type || 'credit')
    setDraftAmount(resData.amount || resData.total_amount ? String(resData.amount || resData.total_amount) : '')
    setDraftDesc(resData.description || '')
  }

  const pickSupportedMime = () => {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4',
    ]
    return candidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m))
  }

  const showTemporarySttNotice = (msg, durationMs = 3000) => {
    if (sttNoticeTimerRef.current) clearTimeout(sttNoticeTimerRef.current)
    setSttNotice(msg)
    if (durationMs > 0) {
      sttNoticeTimerRef.current = setTimeout(() => {
        setSttNotice('')
        sttNoticeTimerRef.current = null
      }, durationMs)
    }
  }

  const processVoiceBlob = async (blob, filename = 'voice-entry.webm', browserTranscript = '') => {
    if (inFlightVoiceRef.current) return
    const cleanBrowserText = String(browserTranscript || '').trim()
    if (cleanBrowserText) {
      setRecognizedText(cleanBrowserText)
    }
    if ((!blob || blob.size < 100) && !cleanBrowserText) {
      setProcessingStage('')
      setVoiceBusy(false)
      setAiError('Recording error: Audio was empty or too short. Press Record Voice, speak clearly, then press Stop.')
      return
    }
    inFlightVoiceRef.current = true
    setAiError('')
    setAiSuccess('')
    setSttNotice('')
    setDraft(null)
    setPendingVoiceSession(null)
    setUnclearIntentInfo(null)
    setBalanceReply(null)
    setVoiceBusy(true)
    const noServerSttConfigured =
      health !== null && !health.openai_configured && !health.groq_configured
    const serverQuotaKnownExhausted =
      Boolean(health?.openai_quota_exhausted) && !health?.groq_configured
    const skipOpenAi =
      noServerSttConfigured ||
      serverQuotaKnownExhausted ||
      Date.now() < openAiSttCooldownUntilRef.current
    const hasValidBrowserTranscript = cleanBrowserText.length >= 2
    const preferBrowserImmediate = false
    const devInfo = detectMobileDeviceInfo()
    let capturedSttStatus = skipOpenAi ? (serverQuotaKnownExhausted ? 429 : null) : null
    let capturedSttErrCat = skipOpenAi ? (serverQuotaKnownExhausted ? 'quota_exhausted_cached' : 'no_server_key') : 'none'
    setProcessingStage('Processing speech...')
    try {
      const outcome = await processVoiceWithFallback({
        audioBlob: blob,
        filename,
        voiceLanguage,
        browserTranscript: cleanBrowserText,
        skipOpenAiStt: skipOpenAi,
        preferBrowserTranscript: preferBrowserImmediate,
        onQuotaExhausted: () => {
          const until = Date.now() + 300000
          openAiSttCooldownUntilRef.current = until
          try {
            sessionStorage.setItem('aj_openai_stt_cooldown_until', String(until))
          } catch {
            // Ignore
          }
          window.dispatchEvent(new CustomEvent('aj-openai-quota-status', { detail: { exhausted: true } }))
        },
        uploadStt: async (fileBlob, fname, lang) => {
          const sttTimeoutMs = hasValidBrowserTranscript ? 8000 : 18000
          const controller = new AbortController()
          const abortTid = setTimeout(() => controller.abort(), sttTimeoutMs)
          try {
            const fd = new FormData()
            fd.append('file', fileBlob, fname)
            fd.append('output_language', lang)
            const res = await api.post('/api/ai/transcribe-voice', fd, {
              timeout: sttTimeoutMs,
              signal: controller.signal,
            })
            capturedSttStatus = res.status || 200
            capturedSttErrCat = 'none'
            return res.data
          } catch (uploadErr) {
            capturedSttStatus = Number(uploadErr?.response?.status || 0) || null
            capturedSttErrCat =
              uploadErr?.name === 'AbortError' || uploadErr?.code === 'ERR_CANCELED'
                ? 'timeout_or_aborted'
                : capturedSttStatus === 429
                  ? 'quota_or_rate_limit'
                  : capturedSttStatus
                    ? `http_${capturedSttStatus}`
                    : 'network_error'
            throw uploadErr
          } finally {
            clearTimeout(abortTid)
          }
        },
        parseText: async (textCmd, lang) => {
          setProcessingStage('Processing speech...')
          const controller = new AbortController()
          const abortTid = setTimeout(() => controller.abort(), 12000)
          try {
            const res = await api.post(
              '/api/ai/parse-text',
              { command: textCmd, output_language: lang, source: 'voice' },
              { timeout: 12000, signal: controller.signal },
            )
            return res.data
          } finally {
            clearTimeout(abortTid)
          }
        },
      })

      const finalTranscript = outcome.transcript || cleanBrowserText || ''
      setRecognizedText(finalTranscript)
      setSttLatencyMs(outcome.sttLatencyMs)
      if (isVoiceDebugMode) {
        const diag = {
          device: devInfo.deviceLabel,
          selectedLanguage: voiceLanguage,
          recognitionLang: getSpeechRecognitionLang(voiceLanguage),
          recognitionEngine: outcome.source,
          audioMimeType: blob?.type || preferredMimeRef.current || 'none',
          audioDurationSec: recordingSeconds,
          transcriptSource: outcome.source,
          sttHttpStatus: capturedSttStatus,
          sttErrorCategory: capturedSttErrCat,
        }
        setVoiceDiagnostics(diag)
        console.debug('[VoiceDebug]', diag)
      }
      if (!finalTranscript || finalTranscript.trim().length < 2 || outcome.draft?.intent === 'unclear_intent') {
        showTemporarySttNotice('Could not understand clearly. Please repeat.', 4000)
      } else {
        showTemporarySttNotice('Voice understood.', 3000)
      }
      if (outcome.draft) {
        populateDraft(outcome.draft, 'voice')
      }
    } catch (err) {
      if (isVoiceDebugMode) {
        const diag = {
          device: devInfo.deviceLabel,
          selectedLanguage: voiceLanguage,
          recognitionLang: getSpeechRecognitionLang(voiceLanguage),
          recognitionEngine: 'failed',
          audioMimeType: blob?.type || preferredMimeRef.current || 'none',
          audioDurationSec: recordingSeconds,
          transcriptSource: cleanBrowserText ? 'browser_partial' : 'none',
          sttHttpStatus: capturedSttStatus,
          sttErrorCategory: capturedSttErrCat || 'failed',
        }
        setVoiceDiagnostics(diag)
        console.debug('[VoiceDebug]', diag)
      }
      const preserved = err?.capturedTranscript || cleanBrowserText
      if (preserved) {
        setRecognizedText(preserved)
      }
      const rawMsg = formatApiError(err)
      const stagePrefix =
        err?.stage === 'parsing'
          ? 'Parsing failed: '
          : 'Recognition failed: '
      setAiError(`${stagePrefix}${rawMsg}`)
    } finally {
      setProcessingStage('')
      inFlightVoiceRef.current = false
      setVoiceBusy(false)
    }
  }

  const reExtractEditedTranscript = async () => {
    const clean = recognizedText.trim()
    if (!clean || textBusy) return
    setAiError('')
    setAiSuccess('')
    setTextBusy(true)
    setProcessingStage('Processing edited text...')
    try {
      const res = await api.post(
        '/api/ai/parse-text',
        { command: clean, output_language: voiceLanguage, source: 'voice' },
        { timeout: 15000 },
      )
      populateDraft(
        { ...res.data, transcript: clean, output_language: voiceLanguage, latency_ms: sttLatencyMs },
        'voice',
      )
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setProcessingStage('')
      setTextBusy(false)
    }
  }

  const handleParseText = async (e) => {
    e?.preventDefault()
    if (!command.trim() || textBusy) return
    setAiError('')
    setAiSuccess('')
    setTextBusy(true)
    try {
      const res = await api.post('/api/ai/parse-text', { command }, { timeout: 15000 })
      populateDraft(res.data, 'text')
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setTextBusy(false)
    }
  }

  const getOrInitMicStream = async () => {
    const existing = micStreamRef.current
    if (existing) {
      const tracks = existing.getAudioTracks()
      if (tracks.length > 0 && tracks[0].readyState === 'live') {
        tracks.forEach((t) => {
          t.enabled = true
        })
        return existing
      }
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    micStreamRef.current = stream
    return stream
  }

  const startSpeechRecognition = () => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRec || userStoppedRef.current || !recordingActiveRef.current) return
    if (speechStartingRef.current || speechRecRef.current) return

    const rec = new SpeechRec()
    rec.continuous = true
    rec.interimResults = true
    rec.maxAlternatives = 1
    const targetLang = speechLangOverrideRef.current || getSpeechRecognitionLang(voiceLanguage)
    rec.lang = targetLang

    rec.onstart = () => {
      speechStartingRef.current = false
    }

    rec.onresult = (ev) => {
      const combined = speechAccRef.current.handleResultEvent(ev.results)
      if (combined) setLiveInterimText(combined)
    }

    rec.onerror = (ev) => {
      const code = String(ev?.error || '').toLowerCase()
      speechStartingRef.current = false
      // iOS Safari frequently rejects 'ur-PK' with 'language-not-supported';
      // automatically step down to 'en-IN' -> 'en-PK' instead of killing mic capture.
      if (code === 'language-not-supported') {
        if (targetLang === 'ur-PK') {
          speechLangOverrideRef.current = 'en-IN'
          return
        }
        if (targetLang === 'en-IN') {
          speechLangOverrideRef.current = 'en-PK'
          return
        }
      }
      if (!shouldRestartSpeechRecognition(code, userStoppedRef.current)) {
        speechCanRestartRef.current = false
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          showTemporarySttNotice('Microphone permission denied', 5000)
        } else if (code === 'audio-capture' || code === 'language-not-supported') {
          showTemporarySttNotice('Voice recognition unavailable', 5000)
        }
      }
    }

    rec.onend = () => {
      speechStartingRef.current = false
      speechAccRef.current.commitSession()
      const currentText = speechAccRef.current.getFullTranscript()
      if (currentText) setLiveInterimText(currentText)
      speechRecRef.current = null

      if (userStoppedRef.current || !recordingActiveRef.current) {
        const resolveEnd = speechEndResolveRef.current
        speechEndResolveRef.current = null
        if (resolveEnd) resolveEnd()
        return
      }

      // Keep SpeechRecognition alive across Chrome/Edge auto-stops until user presses Stop
      if (speechCanRestartRef.current) {
        if (speechRestartTimerRef.current) clearTimeout(speechRestartTimerRef.current)
        speechRestartTimerRef.current = setTimeout(() => {
          speechRestartTimerRef.current = null
          if (!userStoppedRef.current && recordingActiveRef.current && speechCanRestartRef.current) {
            startSpeechRecognition()
          }
        }, 180)
      }
    }

    try {
      speechRecRef.current = rec
      speechStartingRef.current = true
      rec.start()
    } catch {
      speechStartingRef.current = false
      speechRecRef.current = null
    }
  }

  const startRecording = async () => {
    if (recording || recordingActiveRef.current || voiceBusy) return
    setAiError('')
    setAiSuccess('')
    setSttNotice('')
    setLiveInterimText('')
    speechAccRef.current.reset()
    speechLangOverrideRef.current = null
    userStoppedRef.current = false
    recordingActiveRef.current = true
    speechCanRestartRef.current = true
    speechStartingRef.current = false
    if (speechRestartTimerRef.current) {
      clearTimeout(speechRestartTimerRef.current)
      speechRestartTimerRef.current = null
    }

    const hasSpeechRec = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition)
    const isMobileBrowser = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
    const skipMediaOnMobileFallback =
      isMobileBrowser &&
      hasSpeechRec &&
      ((health !== null && !health.openai_configured && !health.groq_configured) ||
        Date.now() < openAiSttCooldownUntilRef.current)

    let mediaStarted = false
    if (!skipMediaOnMobileFallback) {
      try {
        const stream = await getOrInitMicStream()
        const preferredMime = pickSupportedMime()
        preferredMimeRef.current = preferredMime || null
        const recorder = new MediaRecorder(stream, {
          ...(preferredMime ? { mimeType: preferredMime } : {}),
          audioBitsPerSecond: 24000,
        })
        chunksRef.current = []
        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunksRef.current.push(e.data)
        }
        recorder.onerror = () => {
          // Never interrupt SpeechRecognition if MediaRecorder hits an unexpected glitch
          setSttNotice('Audio recorder paused unexpectedly — live speech recognition is still listening.')
        }
        recorder.onstop = () => {
          const resolveRec = recorderStopResolveRef.current
          recorderStopResolveRef.current = null
          if (resolveRec) resolveRec()
        }
        mediaRecorderRef.current = recorder
        recorder.start(250)
        mediaStarted = true
      } catch {
        // Allow browser SpeechRecognition to still work even if MediaRecorder fails
        mediaRecorderRef.current = null
      }
    } else {
      mediaRecorderRef.current = null
    }

    if (!mediaStarted && !hasSpeechRec) {
      userStoppedRef.current = true
      recordingActiveRef.current = false
      setAiError('Recording error: Microphone access unavailable. Allow mic permission in Chrome/Edge or use AI text entry.')
      return
    }

    setRecordingSeconds(0)
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = setInterval(() => {
      setRecordingSeconds((s) => s + 1)
    }, 1000)
    setRecording(true)

    startSpeechRecognition()
  }

  const stopRecording = async () => {
    if (!recordingActiveRef.current && !recording) return
    userStoppedRef.current = true
    recordingActiveRef.current = false
    setRecording(false)
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (speechRestartTimerRef.current) {
      clearTimeout(speechRestartTimerRef.current)
      speechRestartTimerRef.current = null
    }
    setProcessingStage('Processing speech...')

    // 1. Wait cleanly for SpeechRecognition final onresult/onend (longer on mobile for isFinal)
    const isMobileBrowser = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
    const speechWaitMs = isMobileBrowser ? 1350 : 900
    const activeRec = speechRecRef.current
    const speechWait = activeRec
      ? new Promise((resolve) => {
          let done = false
          const finish = () => {
            if (done) return
            done = true
            clearTimeout(tid)
            speechEndResolveRef.current = null
            resolve()
          }
          speechEndResolveRef.current = finish
          const tid = setTimeout(() => {
            try {
              activeRec.abort()
            } catch {
              // Ignore
            }
            finish()
          }, speechWaitMs)
          try {
            activeRec.stop()
          } catch {
            finish()
          }
        })
      : Promise.resolve()

    // 2. Wait cleanly for MediaRecorder onstop (bounded at 900ms)
    const activeMedia = mediaRecorderRef.current
    const mediaWait =
      activeMedia && activeMedia.state !== 'inactive'
        ? new Promise((resolve) => {
            let done = false
            const finish = () => {
              if (done) return
              done = true
              clearTimeout(tid)
              recorderStopResolveRef.current = null
              resolve()
            }
            recorderStopResolveRef.current = finish
            const tid = setTimeout(finish, 900)
            try {
              activeMedia.stop()
            } catch {
              finish()
            }
          })
        : Promise.resolve()

    await Promise.all([speechWait, mediaWait])

    // Commit any trailing interim words before reading final accumulated transcript
    speechAccRef.current.commitSession()
    const capturedSpeech = speechAccRef.current.getFullTranscript()
    setLiveInterimText('')

    // Release microphone tracks cleanly after both recorders finished
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop())
      micStreamRef.current = null
    }

    const mimeType = preferredMimeRef.current || activeMedia?.mimeType || 'audio/webm'
    const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : 'webm'
    const blob = chunksRef.current.length ? new Blob(chunksRef.current, { type: mimeType }) : null
    chunksRef.current = []
    mediaRecorderRef.current = null

    await processVoiceBlob(blob, `voice-entry.${ext}`, capturedSpeech)
  }

  const handleAudioUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    await processVoiceBlob(file, file.name)
  }

  const handleReceiptUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setAiError('')
    setReceiptBusy(true)
    const fd = new FormData()
    fd.append('file', file)
    try {
      const res = await api.post('/api/ai/parse-receipt', fd)
      populateDraft(res.data, 'image')
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setReceiptBusy(false)
    }
  }

  const confirmAddCustomer = async (e) => {
    e.preventDefault()
    if (!addCustomerDraft || savingDraft) return
    const cleanName = String(addCustomerDraft.full_name || '').trim()
    const cleanPhone = String(addCustomerDraft.phone_number || '').trim()
    if (!cleanName || !cleanPhone) {
      setAiError('Please enter both customer name and mobile number before saving.')
      return
    }
    setAiError('')
    setSavingDraft(true)
    try {
      const res = await api.post('/api/customers', {
        full_name: cleanName,
        phone_number: cleanPhone,
        credit_limit: Number(addCustomerDraft.credit_limit || 20000),
      })
      setAddCustomerDraft(null)
      setRecognizedText('')
      setCommand('')
      setAiSuccess(`Customer "${res.data.full_name}" added (${res.data.phone_number}).`)
      await onRefresh()
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setSavingDraft(false)
    }
  }

  const completeNewVoiceCustomer = async (e) => {
    e.preventDefault()
    if (!pendingVoiceSession?.pending_session_token || savingDraft) return
    const phoneTrimmed = newVoicePhone.trim()
    if (!phoneTrimmed) {
      setAiError('Please enter a valid Pakistani mobile number (e.g., 03421583860).')
      return
    }
    setAiError('')
    setSavingDraft(true)
    setProcessingStage('Saving new customer & resuming voice transaction...')
    const controller = new AbortController()
    const abortTid = setTimeout(() => controller.abort(), 12000)
    try {
      const res = await api.post(
        `/api/ai/voice-pending/${pendingVoiceSession.pending_session_token}/complete-customer`,
        { phone_number: phoneTrimmed },
        { timeout: 12000, signal: controller.signal },
      )
      const data = res.data
      setPendingVoiceSession(null)
      setNewVoicePhone('')
      setDraft({
        source: 'voice',
        matched_customer: data.customer,
        customer_name_detected: data.customer.full_name,
        customer_phone_display: data.customer.phone_number,
        tx_type: data.tx_type || 'credit',
        amount: data.amount,
        description: data.description,
        pending_session_token: data.pending_session_token,
        idempotency_key: `voice-${data.pending_session_token}`,
      })
      setDraftCustomerId(String(data.customer.id))
      setDraftType(data.tx_type || 'credit')
      setDraftAmount(data.amount != null ? String(data.amount) : '')
      setDraftDesc(data.description || '')
      void onRefresh().catch(() => {})
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      clearTimeout(abortTid)
      setProcessingStage('')
      setSavingDraft(false)
    }
  }

  const cancelPendingVoice = async () => {
    const token = pendingVoiceSession?.pending_session_token || draft?.pending_session_token
    setPendingVoiceSession(null)
    setDraft(null)
    setAddCustomerDraft(null)
    setUnclearIntentInfo(null)
    setNewVoicePhone('')
    setRecognizedText('')
    if (token) {
      try {
        await api.post(`/api/ai/voice-pending/${token}/cancel`)
      } catch {
        // Ignore
      }
    }
  }

  const confirmAndSaveDraft = async (e) => {
    e.preventDefault()
    if (savingDraft) return
    if (!draftCustomerId) {
      setAiError(
        draft?.customer_name_detected
          ? `Customer "${draft.customer_name_detected}" is not saved yet. Click "+ Add as New Customer" above first, or select an existing customer.`
          : 'Please select or create a customer before confirming.',
      )
      return
    }
    const amtNum = Number(draftAmount)
    if (!['credit', 'payment'].includes(draftType)) {
      setAiError('Please select Transaction Type (Credit or Payment Received) before confirming.')
      return
    }
    if (!Number.isFinite(amtNum) || amtNum <= 0) {
      setAiError('Please enter a valid positive PKR amount before confirming.')
      return
    }
    setAiError('')
    setSavingDraft(true)
    try {
      const pendingToken = draft?.pending_session_token
      const controller = new AbortController()
      const abortTid = setTimeout(() => controller.abort(), 12000)
      let txRes
      try {
        txRes = await api.post(
          '/api/transactions',
          {
            customer_id: Number(draftCustomerId),
            tx_type: draftType,
            amount: amtNum,
            description: draftDesc || `AI ${draft.source} entry`,
            entry_source: draft.source,
            confirmation_status: 'confirmed',
            idempotency_key: draft?.idempotency_key || undefined,
            send_whatsapp: sendWhatsapp,
          },
          { timeout: 12000, signal: controller.signal },
        )
      } finally {
        clearTimeout(abortTid)
      }
      const saved = txRes.data
      if (pendingToken) {
        try {
          await api.post(`/api/ai/voice-pending/${pendingToken}/mark-completed`, {}, { timeout: 6000 })
        } catch {
          // Ignore
        }
      }
      setDraft(null)
      setPendingVoiceSession(null)
      setCommand('')
      setRecognizedText('')
      const typeLabel = saved?.tx_type === 'payment' ? 'Payment' : 'Credit'
      const balText =
        saved?.updated_balance !== undefined && saved?.updated_balance !== null
          ? ` Updated balance: ${formatPKR(saved.updated_balance)}.`
          : ''
      const waNote =
        saved?.whatsapp_status === 'submitted'
          ? ' WhatsApp receipt submitted.'
          : saved?.whatsapp_status === 'failed'
          ? ' (WhatsApp receipt failed — ledger saved safely.)'
          : ''
      setAiSuccess(
        `Saved ${typeLabel} of ${formatPKR(saved?.amount ?? amtNum)} for ${saved?.customer_name || 'customer'}!${balText}${waNote}`,
      )
      await onRefresh()
    } catch (err) {
      setAiError(`Saving failed: ${formatApiError(err)} Transaction was NOT saved.`)
    } finally {
      setSavingDraft(false)
    }
  }

  const speakReplyText = (text) => {
    try {
      if (typeof window === 'undefined' || !window.speechSynthesis || !text) return
      window.speechSynthesis.cancel()
      const clean = String(text).replace(/[*#`]/g, '').trim()
      if (!clean) return
      const utter = new SpeechSynthesisUtterance(clean)
      const hasUrdu = /[\u0600-\u06FF]/.test(clean)
      utter.lang = hasUrdu ? 'ur-PK' : 'en-PK'
      utter.rate = 1.02
      window.speechSynthesis.speak(utter)
    } catch {
      // Ignore speech synthesis errors on unsupported browsers
    }
  }

  const askChatbot = async (questionText) => {
    const q = (questionText || chatInput).trim()
    if (!q || chatLoading) return
    const nextHistory = [...chatHistory, { role: 'user', text: q }]
    setChatHistory(nextHistory)
    if (!questionText) setChatInput('')
    setChatLoading(true)
    const controller = new AbortController()
    const abortTid = setTimeout(() => controller.abort(), 14000)
    try {
      const res = await api.post(
        '/api/ai/shop-manager',
        {
          message: q,
          history: chatHistory.slice(-10).map((m) => ({ role: m.role, text: m.text })),
          language: voiceLanguage,
        },
        { timeout: 14000, signal: controller.signal },
      )
      const data = res.data
      setChatHistory((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: data.reply,
          mode: data.mode,
          aiStatus: data.ai_status,
          toolsUsed: data.tools_used,
        },
      ])
      if (autoSpeakReply && data.reply) {
        speakReplyText(data.reply)
      }
      if (data.action?.data) {
        populateDraft(data.action.data, 'text')
      }
    } catch (err) {
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: `Error: ${formatApiError(err)}`, mode: 'error' },
      ])
    } finally {
      clearTimeout(abortTid)
      setChatLoading(false)
    }
  }

  const toggleManagerVoice = () => {
    if (mgrListening) {
      mgrStoppedRef.current = true
      setMgrListening(false)
      try {
        mgrRecRef.current?.stop()
      } catch {
        // Ignore
      }
      return
    }
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRec) {
      setAiError('Browser speech recognition unavailable here. Please type your message or use Chrome/Edge.')
      return
    }
    mgrAccRef.current.reset()
    mgrStoppedRef.current = false
    setMgrListening(true)

    const startMgrRec = () => {
      if (mgrStoppedRef.current) return
      const rec = new SpeechRec()
      rec.continuous = true
      rec.interimResults = true
      rec.lang = getSpeechRecognitionLang(voiceLanguage)
      rec.onresult = (ev) => {
        const txt = mgrAccRef.current.handleResultEvent(ev.results)
        if (txt) setChatInput(txt)
      }
      rec.onerror = () => {}
      rec.onend = () => {
        mgrAccRef.current.commitSession()
        mgrRecRef.current = null
        if (!mgrStoppedRef.current) {
          setTimeout(startMgrRec, 150)
          return
        }
        const finalMsg = mgrAccRef.current.getFullTranscript()
        setMgrListening(false)
        if (finalMsg) {
          setChatInput('')
          void askChatbot(finalMsg)
        }
      }
      try {
        mgrRecRef.current = rec
        rec.start()
      } catch {
        mgrStoppedRef.current = true
        setMgrListening(false)
      }
    }
    startMgrRec()
  }

  const fetchDailyReport = async () => {
    setReportLoading(true)
    try {
      const res = await api.get('/api/ai/daily-report')
      setReport(res.data)
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setReportLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[var(--text-main)]">AI Intelligence Studio</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Voice, Receipt Vision &amp; Urdu/English Text Entry — Always verified by owner before saving.
          </p>
        </div>
        {health && !health.openai_configured && !health.groq_configured && (
          <div
            className="rounded-full border px-4 py-1.5 text-xs flex items-center gap-2"
            style={{
              backgroundColor: 'var(--warn-bg)',
              borderColor: 'var(--warn-border)',
              color: 'var(--warn-text)',
            }}
          >
            <AlertCircle className="w-4 h-4" />
            <span>OpenAI key unset — Text &amp; Chatbot use verified deterministic fallback; Voice/Vision require key.</span>
          </div>
        )}
      </div>

      {aiError && (
        <div
          role="alert"
          className="rounded-xl border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--danger-bg)',
            borderColor: 'var(--danger-border)',
            color: 'var(--danger-text)',
          }}
        >
          {aiError}
        </div>
      )}

      {aiSuccess && (
        <div
          role="status"
          className="rounded-xl border px-4 py-3 text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--success-bg)',
            borderColor: 'var(--success-border)',
            color: 'var(--success-text)',
          }}
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{aiSuccess}</span>
        </div>
      )}

      {/* Row 1: Smart Entry + Verification Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="saas-card p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[var(--accent-primary)]" />
            <h2 className="text-base font-bold text-[var(--text-main)]">
              Voice, Receipt &amp; Natural Text Entry
            </h2>
          </div>

          {/* Text Command */}
          <form onSubmit={handleParseText} className="space-y-2">
            <label className="text-xs font-semibold text-[var(--text-main)] block">
              Natural Command (Urdu / Roman Urdu / English)
            </label>
            <div className="flex gap-2">
              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder='e.g., "Shahmeer ke account mein 500 rupay ka udhaar add kar do"'
                className="saas-input flex-1 rounded-full px-4 py-2.5 text-xs"
              />
              <button
                disabled={textBusy}
                type="submit"
                className="btn-primary rounded-full px-4 py-2 text-xs"
              >
                {textBusy ? 'Parsing...' : 'Extract'}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SAMPLE_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setCommand(p)}
                  className="text-[11px] px-2.5 py-1 rounded-full bg-[var(--bg-main)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
                >
                  {p}
                </button>
              ))}
            </div>
          </form>

          {/* Voice + Receipt Cards */}
          <div className="grid grid-cols-1 gap-3 pt-2 border-t border-[var(--border-color)]">
            <div className="saas-panel p-4 space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-3 flex-nowrap">
                <span className="text-xs sm:text-sm font-bold text-[var(--text-main)] whitespace-nowrap">
                  Fast Voice Entry
                </span>
                <span className="text-[11px] font-semibold text-[var(--accent-primary)] whitespace-nowrap shrink-0">
                  Low-latency STT
                </span>
              </div>
              <div className="flex items-center gap-1 rounded-full bg-[var(--bg-card)] p-1 border border-[var(--border-color)]">
                {[
                  { id: 'roman_urdu', label: 'Roman Urdu' },
                  { id: 'english', label: 'English' },
                  { id: 'urdu', label: 'اردو' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setVoiceLanguage(opt.id)}
                    aria-pressed={voiceLanguage === opt.id}
                    className={`flex-1 rounded-full px-3 py-1.5 text-[11px] font-semibold whitespace-nowrap transition ${
                      voiceLanguage === opt.id
                        ? 'btn-primary'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-nowrap items-center gap-2">
                {!recording ? (
                  <button
                    type="button"
                    disabled={voiceBusy}
                    onClick={startRecording}
                    className="btn-primary inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Mic className="w-3.5 h-3.5 shrink-0" /> Record Voice
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold border whitespace-nowrap shrink-0"
                    style={{
                      backgroundColor: 'var(--warn-bg)',
                      borderColor: 'var(--warn-border)',
                      color: 'var(--warn-text)',
                    }}
                  >
                    <span className="h-2 w-2 rounded-full bg-current animate-ping shrink-0" />
                    <Square className="w-3 h-3 fill-current shrink-0" />
                    <span>
                      Stop ({String(Math.floor(recordingSeconds / 60)).padStart(2, '0')}:
                      {String(recordingSeconds % 60).padStart(2, '0')})
                    </span>
                  </button>
                )}
                <label
                  className={`btn-secondary inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 ${
                    voiceBusy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5 shrink-0" /> Audio
                  <input
                    type="file"
                    accept="audio/*"
                    disabled={voiceBusy}
                    onChange={handleAudioUpload}
                    className="hidden"
                  />
                </label>
              </div>
              {recording && (
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold text-[var(--accent-primary)]">
                    Listening...
                  </p>
                  {liveInterimText && (
                    <p className="text-[11px] text-[var(--text-main)] bg-[var(--bg-card)] border border-[var(--border-color)] rounded-lg px-2.5 py-1.5 italic">
                      &ldquo;{liveInterimText}&rdquo;
                    </p>
                  )}
                </div>
              )}
              {processingStage && (
                <div className="flex items-center gap-2 text-[11px] text-[var(--accent-primary)] font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{processingStage}</span>
                </div>
              )}
              {sttNotice && (
                <p className="text-[11px] text-[var(--warn-text)] bg-[var(--warn-bg)] border border-[var(--warn-border)] rounded-lg px-2.5 py-1.5">
                  {sttNotice}
                </p>
              )}
              {isVoiceDebugMode && voiceDiagnostics && (
                <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] px-2.5 py-2 text-[10px] font-mono text-[var(--text-secondary)] space-y-0.5">
                  <div className="font-bold text-[var(--text-main)]">Voice Diagnostics (Dev)</div>
                  <div>Device: {voiceDiagnostics.device} | Lang: {voiceDiagnostics.selectedLanguage} ({voiceDiagnostics.recognitionLang})</div>
                  <div>Engine: {voiceDiagnostics.recognitionEngine} | Source: {voiceDiagnostics.transcriptSource}</div>
                  <div>MIME: {voiceDiagnostics.audioMimeType} | Duration: {voiceDiagnostics.audioDurationSec}s</div>
                  <div>STT HTTP: {voiceDiagnostics.sttHttpStatus ?? 'n/a'} | Error: {voiceDiagnostics.sttErrorCategory}</div>
                </div>
              )}
            </div>

            <div className="saas-panel p-4 space-y-2">
              <span className="text-xs font-bold text-[var(--text-main)] block">
                Receipt / Bill Vision
              </span>
              <label className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-[var(--accent-primary)]" />{' '}
                {receiptBusy ? 'Scanning Bill...' : 'Upload Bill Image'}
                <input type="file" accept="image/*" onChange={handleReceiptUpload} className="hidden" />
              </label>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Extracts items, prices &amp; total PKR.
              </p>
            </div>
          </div>

          {balanceReply && (
            <div
              className="rounded-xl border p-4 text-xs font-medium"
              style={{
                backgroundColor: 'var(--success-bg)',
                borderColor: 'var(--success-border)',
                color: 'var(--success-text)',
              }}
            >
              {balanceReply}
            </div>
          )}
        </div>

        {/* Owner Confirmation Preview Panel */}
        <div className="saas-card p-6">
          <h2 className="text-base font-bold text-[var(--text-main)] mb-1">
            Owner Confirmation Preview
          </h2>
          <p className="text-xs text-[var(--text-secondary)] mb-4">
            AI never modifies balances automatically. Review and approve below.
          </p>

          {recognizedText && (
            <div className="saas-panel p-3 space-y-2 text-xs mb-4">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                <span className="font-bold text-[var(--accent-primary)] uppercase">
                  Recognized Speech ({voiceLanguage.replace('_', ' ')}) — Editable
                </span>
                {sttLatencyMs && <span>STT: {sttLatencyMs} ms</span>}
              </div>
              <textarea
                rows={2}
                value={recognizedText}
                onChange={(e) => setRecognizedText(e.target.value)}
                aria-label="Editable recognized speech transcript"
                className="saas-input w-full rounded-lg p-2 text-xs"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={textBusy}
                  onClick={reExtractEditedTranscript}
                  className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px]"
                >
                  <RefreshCw className="w-3 h-3" /> Apply Edit &amp; Re-Extract
                </button>
              </div>
            </div>
          )}

          {pendingVoiceSession ? (
            <form onSubmit={completeNewVoiceCustomer} className="animate-card-enter space-y-4 text-xs">
              <div
                className="rounded-xl border p-4 space-y-1"
                style={{
                  backgroundColor: 'var(--warn-bg)',
                  borderColor: 'var(--warn-border)',
                  color: 'var(--warn-text)',
                }}
              >
                <p className="font-bold text-sm">
                  New customer detected: {pendingVoiceSession.customer_name_detected}. Please enter mobile number.
                </p>
                <p className="text-[11px] opacity-90">
                  Your voice transaction is preserved — no need to record again.
                </p>
              </div>

              <div className="saas-panel p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Customer Name:</span>
                  <span className="font-bold text-[var(--text-main)]">
                    {pendingVoiceSession.customer_name_detected}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Transaction Type:</span>
                  <span className="font-bold uppercase text-[var(--accent-primary)]">
                    {pendingVoiceSession.tx_type || 'credit'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Amount:</span>
                  <span className="font-bold text-[var(--text-main)]">
                    {pendingVoiceSession.amount != null
                      ? formatPKR(pendingVoiceSession.amount)
                      : 'Enter on next step'}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Mobile Number *
                </label>
                <input
                  autoFocus
                  required
                  type="text"
                  value={newVoicePhone}
                  onChange={(e) => setNewVoicePhone(e.target.value)}
                  placeholder="03001234567"
                  className="saas-input w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={cancelPendingVoice}
                  className="btn-secondary px-4 py-2 rounded-full"
                >
                  Cancel
                </button>
                <button
                  disabled={savingDraft || !newVoicePhone.trim()}
                  type="submit"
                  className="btn-primary px-5 py-2 rounded-full flex items-center gap-1.5 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{savingDraft ? 'Saving...' : 'Save Number & Continue'}</span>
                </button>
              </div>
            </form>
          ) : addCustomerDraft ? (
            <form onSubmit={confirmAddCustomer} className="animate-card-enter space-y-3 text-xs">
              <div className="saas-panel p-3">
                <p className="font-bold text-[var(--text-main)]">Confirm New Customer Details</p>
                {addCustomerDraft.existing_match && (
                  <p className="text-[11px] text-[var(--warn-text)] mt-1">
                    Note: Existing customer &ldquo;{addCustomerDraft.existing_match.full_name}&rdquo; found with similar name. Ensure phone number is unique.
                  </p>
                )}
              </div>
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">Full Name *</label>
                <input
                  required
                  value={addCustomerDraft.full_name}
                  onChange={(e) => setAddCustomerDraft((p) => ({ ...p, full_name: e.target.value }))}
                  className="saas-input w-full rounded-xl px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--text-main)] font-semibold mb-1">Mobile Number *</label>
                  <input
                    required
                    value={addCustomerDraft.phone_number}
                    onChange={(e) => setAddCustomerDraft((p) => ({ ...p, phone_number: e.target.value }))}
                    placeholder="03001234567"
                    className="saas-input w-full rounded-xl px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-main)] font-semibold mb-1">Credit Limit (PKR)</label>
                  <input
                    type="number"
                    min="500"
                    value={addCustomerDraft.credit_limit}
                    onChange={(e) => setAddCustomerDraft((p) => ({ ...p, credit_limit: e.target.value }))}
                    className="saas-input w-full rounded-xl px-3 py-2"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddCustomerDraft(null)}
                  className="btn-secondary px-4 py-2 rounded-full"
                >
                  Cancel
                </button>
                <button
                  disabled={
                    savingDraft ||
                    !draftCustomerId ||
                    !['credit', 'payment'].includes(draftType) ||
                    !(Number(draftAmount) > 0)
                  }
                  type="submit"
                  className="btn-primary px-5 py-2 rounded-full flex items-center gap-1.5 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{savingDraft ? 'Saving...' : 'Create Customer'}</span>
                </button>
              </div>
            </form>
          ) : actionResult ? (
            <div className="animate-card-enter space-y-3 text-xs">
              {actionResult.intent === 'outstanding_summary' && (
                <div className="space-y-2.5">
                  <div className="saas-panel p-3 flex items-center justify-between">
                    <span className="font-bold text-[var(--text-main)]">
                      Outstanding Customers ({actionResult.action_data?.count ?? 0})
                    </span>
                    <span className="font-extrabold text-sm" style={{ color: 'var(--credit-text)' }}>
                      {formatPKR(actionResult.action_data?.total_outstanding ?? 0)}
                    </span>
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-1.5">
                    {(actionResult.action_data?.customers || []).map((c) => (
                      <div key={c.id} className="flex items-center justify-between rounded-xl border border-[var(--border-color)] px-3 py-2">
                        <div>
                          <span className="font-bold text-[var(--text-main)] block">{c.full_name}</span>
                          <span className="text-[11px] text-[var(--text-secondary)]">{c.phone_number}</span>
                        </div>
                        <span className="font-bold" style={{ color: 'var(--credit-text)' }}>
                          {formatPKR(c.current_balance)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {actionResult.intent === 'search_customer' && (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {(actionResult.action_data?.customers || []).length === 0 ? (
                    <p className="text-[var(--text-secondary)]">No matching customers found.</p>
                  ) : (
                    actionResult.action_data.customers.map((c) => (
                      <div key={c.id} className="flex items-center justify-between rounded-xl border border-[var(--border-color)] px-3 py-2">
                        <div>
                          <span className="font-bold text-[var(--text-main)] block">{c.full_name}</span>
                          <span className="text-[11px] text-[var(--text-secondary)]">{c.phone_number} · Limit {formatPKR(c.credit_limit)}</span>
                        </div>
                        <span className="font-bold text-[var(--text-main)]">{formatPKR(c.current_balance)}</span>
                      </div>
                    ))
                  )}
                </div>
              )}

              {actionResult.intent === 'search_transactions' && (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {(actionResult.action_data?.transactions || []).length === 0 ? (
                    <p className="text-[var(--text-secondary)]">No matching transactions found.</p>
                  ) : (
                    actionResult.action_data.transactions.map((t) => (
                      <div key={t.id} className="flex items-center justify-between rounded-xl border border-[var(--border-color)] px-3 py-2">
                        <div>
                          <span className="font-bold text-[var(--text-main)] block">
                            {t.customer_name} · <span className="uppercase">{t.tx_type}</span>
                          </span>
                          <span className="text-[11px] text-[var(--text-secondary)]">
                            {t.tx_date} · {t.description}
                          </span>
                        </div>
                        <span
                          className="font-bold"
                          style={{ color: t.tx_type === 'payment' ? 'var(--payment-text)' : 'var(--credit-text)' }}
                        >
                          {t.tx_type === 'payment' ? '-' : '+'} {formatPKR(t.amount)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}

              {actionResult.intent === 'ledger_report' && (
                <div className="space-y-2.5">
                  {actionResult.action_data?.scope === 'customer' && actionResult.action_data.customer && (
                    <div className="saas-panel p-3 space-y-1">
                      <div className="flex justify-between font-bold text-[var(--text-main)]">
                        <span>{actionResult.action_data.customer.full_name} Ledger</span>
                        <span>Balance: {formatPKR(actionResult.action_data.customer.current_balance)}</span>
                      </div>
                      <div className="flex justify-between text-[11px] text-[var(--text-secondary)]">
                        <span>Total Credit: {formatPKR(actionResult.action_data.customer.total_credit)}</span>
                        <span>Total Paid: {formatPKR(actionResult.action_data.customer.total_payments)}</span>
                      </div>
                    </div>
                  )}
                  {actionResult.action_data?.scope === 'store' && actionResult.action_data.summary && (
                    <div className="saas-panel p-3 flex justify-between font-bold text-[var(--text-main)]">
                      <span>Store Ledger ({actionResult.action_data.summary.total_customers} customers)</span>
                      <span>Outstanding: {formatPKR(actionResult.action_data.summary.total_outstanding_credit)}</span>
                    </div>
                  )}
                  <div className="max-h-56 overflow-y-auto space-y-1.5">
                    {(actionResult.action_data?.transactions || []).map((t) => (
                      <div key={t.id} className="flex items-center justify-between rounded-xl border border-[var(--border-color)] px-3 py-1.5">
                        <div>
                          <span className="font-semibold text-[var(--text-main)] block">
                            {t.customer_name} ({t.tx_type})
                          </span>
                          <span className="text-[11px] text-[var(--text-secondary)]">{t.tx_date} · {t.description}</span>
                        </div>
                        <span className="font-bold">{formatPKR(t.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : draft ? (
            <form onSubmit={confirmAndSaveDraft} className="animate-card-enter space-y-3 text-xs">
              {draft.ambiguous && (
                <div
                  role="alert"
                  className="rounded-xl border p-3 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'var(--warn-bg)',
                    borderColor: 'var(--warn-border)',
                    color: 'var(--warn-text)',
                  }}
                >
                  {draft.ambiguity_reason || 'Please choose Credit or Payment before saving.'}
                </div>
              )}
              {draft.customer_phone_display && (
                <div
                  className="rounded-xl border p-3 space-y-1"
                  style={{
                    backgroundColor: 'var(--success-bg)',
                    borderColor: 'var(--success-border)',
                    color: 'var(--success-text)',
                  }}
                >
                  <div className="flex justify-between">
                    <span>Customer Created:</span>
                    <span className="font-bold">{draft.customer_name_detected}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Phone:</span>
                    <span className="font-semibold">{draft.customer_phone_display}</span>
                  </div>
                </div>
              )}
              {draft.items?.length > 0 && (
                <div className="saas-panel p-2.5 space-y-1">
                  <span className="font-bold text-[var(--accent-primary)] block">
                    Extracted Bill Items:
                  </span>
                  {draft.items.map((it, idx) => (
                    <div key={idx} className="flex justify-between text-[var(--text-main)]">
                      <span>
                        {it.name} (x{it.quantity || 1})
                      </span>
                      <span className="font-semibold">{formatPKR(it.price)}</span>
                    </div>
                  ))}
                </div>
              )}
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Customer *
                </label>
                <CustomerCombobox
                  customers={customers}
                  selectedCustomerId={draftCustomerId}
                  onSelectCustomerId={setDraftCustomerId}
                  initialTypedName={draft.customer_name_detected || ''}
                  onCustomerCreated={onRefresh}
                />
                {draft.match_note && (
                  <p className="mt-1.5 text-[11px] text-[var(--warn-text)]">{draft.match_note}</p>
                )}
                {!draftCustomerId && Array.isArray(draft.candidate_customers) && draft.candidate_customers.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--text-secondary)]">Did you mean:</span>
                    {draft.candidate_customers.map((cand) => (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => setDraftCustomerId(String(cand.id))}
                        className="text-[11px] px-2.5 py-1 rounded-full border border-[var(--accent-primary)]/40 bg-[var(--bg-panel)] text-[var(--accent-primary)] font-semibold hover:bg-[var(--bg-secondary)]"
                      >
                        {cand.full_name} ({formatPKR(cand.current_balance)})
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--text-main)] font-semibold mb-1">Type *</label>
                  <select
                    required
                    value={draftType}
                    onChange={(e) => setDraftType(e.target.value)}
                    className="saas-input w-full rounded-xl px-3 py-2"
                  >
                    <option value="">Select Type...</option>
                    <option value="credit">Credit (Udhaar)</option>
                    <option value="payment">Payment Received</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[var(--text-main)] font-semibold mb-1">
                    Amount (PKR) *
                  </label>
                  <input
                    required
                    type="number"
                    min="1"
                    step="0.01"
                    value={draftAmount}
                    onChange={(e) => setDraftAmount(e.target.value)}
                    className="saas-input w-full rounded-xl px-3 py-2 font-bold"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Description
                </label>
                <input
                  value={draftDesc}
                  onChange={(e) => setDraftDesc(e.target.value)}
                  className="saas-input w-full rounded-xl px-3 py-2"
                />
              </div>
              <label className="flex items-center gap-2 text-[var(--text-main)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={sendWhatsapp}
                  onChange={(e) => setSendWhatsapp(e.target.checked)}
                />
                <span>Send WhatsApp receipt (if customer opted in)</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={cancelPendingVoice}
                  className="btn-secondary px-4 py-2 rounded-full"
                >
                  Discard
                </button>
                <button
                  disabled={
                    savingDraft ||
                    !draftCustomerId ||
                    !['credit', 'payment'].includes(draftType) ||
                    !(Number(draftAmount) > 0)
                  }
                  type="submit"
                  className="btn-primary px-5 py-2 rounded-full flex items-center gap-1.5 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{savingDraft ? 'Saving...' : 'Approve & Save'}</span>
                </button>
              </div>
            </form>
          ) : unclearIntentInfo ? (
            <div className="animate-card-enter space-y-3 text-xs">
              <div
                className="rounded-xl border p-4 space-y-2"
                style={{
                  backgroundColor: 'var(--warn-bg)',
                  borderColor: 'var(--warn-border)',
                  color: 'var(--warn-text)',
                }}
              >
                <p className="font-bold text-sm">Clarification Needed — No Transaction Created</p>
                <p>{unclearIntentInfo.clarification_reason || unclearIntentInfo.ambiguity_reason}</p>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Edit the recognized speech above and click <strong>Apply Edit &amp; Re-Extract</strong>, or record again clearly.
              </p>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={cancelPendingVoice}
                  className="btn-secondary px-4 py-2 rounded-full"
                >
                  Discard
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] py-14 text-center text-xs text-[var(--text-secondary)]">
              Submit a voice recording, receipt image, or Urdu/English command on the left to preview extracted details here.
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Chatbot + Daily AI Report */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Conversational AI Shop Manager */}
        <div className="saas-card p-6 flex flex-col h-[480px]">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Bot className="w-5 h-5 text-[var(--accent-primary)]" />
              <h2 className="text-base font-bold text-[var(--text-main)]">
                Conversational AI Shop Manager
              </h2>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const next = !autoSpeakReply
                  setAutoSpeakReply(next)
                  if (!next && typeof window !== 'undefined' && window.speechSynthesis) {
                    window.speechSynthesis.cancel()
                  }
                }}
                title="Toggle spoken voice responses"
                className={`text-[11px] px-2.5 py-1 rounded-full border inline-flex items-center gap-1 ${
                  autoSpeakReply
                    ? 'bg-[var(--bg-panel)] border-[var(--accent-primary)]/40 text-[var(--accent-primary)] font-semibold'
                    : 'bg-[var(--bg-main)] border-[var(--border-color)] text-[var(--text-secondary)]'
                }`}
              >
                {autoSpeakReply ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                <span>{autoSpeakReply ? 'Voice On' : 'Muted'}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setChatHistory([
                    {
                      role: 'assistant',
                      text: 'Assalam-o-Alaikum! Main AL JANNAT Store ka Conversational AI Shop Manager hoon. Poochiye ya bol kar entry banayein.',
                      mode: 'system',
                    },
                  ])
                }
                className="text-[11px] px-2.5 py-1 rounded-full border border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 mb-3">
            {CHAT_QUICK_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => askChatbot(q)}
                className="text-[11px] px-2.5 py-1 rounded-full bg-[var(--bg-panel)] hover:bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--accent-primary)] font-medium"
              >
                {q}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 mb-3">
            {chatHistory.map((m, idx) => (
              <div
                key={idx}
                className={`rounded-2xl px-3.5 py-2.5 text-xs max-w-[88%] ${
                  m.role === 'user'
                    ? 'ml-auto bg-[var(--accent-primary)] text-[var(--accent-contrast)] font-medium'
                    : 'bg-[var(--bg-main)] text-[var(--text-main)] border border-[var(--border-color)]'
                }`}
              >
                <p className="whitespace-pre-wrap">{m.text}</p>
                {m.mode && m.role === 'assistant' && (
                  <div className="flex items-center justify-between gap-2 mt-1 text-[10px] text-[var(--text-secondary)]">
                    <span>
                      {m.mode}
                      {m.aiStatus === 'openai_quota_exceeded' ? ' • OpenAI 429 Quota' : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => speakReplyText(m.text)}
                      className="inline-flex items-center gap-0.5 text-[var(--accent-primary)] hover:underline"
                    >
                      <Volume2 className="w-3 h-3" /> Speak
                    </button>
                  </div>
                )}
              </div>
            ))}
            {chatLoading && (
              <p className="text-xs text-[var(--text-secondary)]">AI Shop Manager is checking Neon database...</p>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              askChatbot()
            }}
            className="flex items-center gap-2"
          >
            <button
              type="button"
              onClick={toggleManagerVoice}
              disabled={chatLoading}
              title={mgrListening ? 'Stop & send voice message' : 'Talk naturally to AI Shop Manager'}
              className={`rounded-full px-3 py-2 text-xs font-semibold inline-flex items-center gap-1 shrink-0 border ${
                mgrListening
                  ? 'bg-[var(--warn-bg)] border-[var(--warn-border)] text-[var(--warn-text)]'
                  : 'bg-[var(--bg-main)] border-[var(--border-color)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {mgrListening ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-3.5 h-3.5 text-[var(--accent-primary)]" />}
              <span>{mgrListening ? 'Send' : 'Talk'}</span>
            </button>
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Talk or type naturally in Urdu, Roman Urdu, English..."
              className="saas-input flex-1 min-w-0 rounded-full px-4 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={chatLoading}
              className="btn-primary rounded-full px-4 py-2 text-xs flex items-center gap-1 shrink-0"
            >
              <Send className="w-3.5 h-3.5" /> Ask
            </button>
          </form>
        </div>

        {/* Daily Report */}
        <div className="saas-card p-6 flex flex-col justify-between h-[460px]">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-[var(--accent-primary)]" />
                <h2 className="text-base font-bold text-[var(--text-main)]">
                  AI Daily Business Report
                </h2>
              </div>
              <button
                type="button"
                onClick={fetchDailyReport}
                disabled={reportLoading}
                className="btn-primary rounded-full px-4 py-1.5 text-xs"
              >
                {reportLoading ? 'Generating...' : 'Generate Report'}
              </button>
            </div>

            {report ? (
              <div className="space-y-3 text-xs overflow-y-auto max-h-[340px] pr-1">
                <div className="grid grid-cols-3 gap-2">
                  <div className="saas-panel p-3">
                    <span className="text-[var(--text-secondary)] block">Daily Credit (+)</span>
                    <span className="font-bold text-sm" style={{ color: 'var(--credit-text)' }}>
                      + {formatPKR(report.daily_credit)}
                    </span>
                  </div>
                  <div className="saas-panel p-3">
                    <span className="text-[var(--text-secondary)] block">Daily Payments (-)</span>
                    <span className="font-bold text-sm" style={{ color: 'var(--payment-text)' }}>
                      - {formatPKR(report.daily_payments)}
                    </span>
                  </div>
                  <div className="saas-panel p-3">
                    <span className="text-[var(--text-secondary)] block">Outstanding</span>
                    <span className="font-bold text-[var(--text-main)] text-sm">
                      {formatPKR(report.outstanding_balance)}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl bg-[var(--bg-main)] border border-[var(--border-color)] p-3 text-[var(--text-main)] whitespace-pre-wrap leading-relaxed">
                  {report.narrative}
                </div>

                {report.suggested_actions?.length > 0 && (
                  <div
                    className="rounded-xl border p-3"
                    style={{
                      backgroundColor: 'var(--warn-bg)',
                      borderColor: 'var(--warn-border)',
                      color: 'var(--warn-text)',
                    }}
                  >
                    <span className="font-bold block mb-1">Suggested Actions</span>
                    <ul className="list-disc pl-4 space-y-1">
                      {report.suggested_actions.map((a, i) => (
                        <li key={i}>{a}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-20 text-xs text-[var(--text-secondary)]">
                Click &ldquo;Generate Report&rdquo; to compile verified database totals, limit alerts, unusual spikes, and suggested shopkeeper actions.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
