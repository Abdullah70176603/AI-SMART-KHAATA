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
} from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'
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
  const [aiBusy, setAiBusy] = useState(false)
  const [balanceReply, setBalanceReply] = useState(null)

  // Voice recording & fast incremental pipeline
  const [recording, setRecording] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [processingStage, setProcessingStage] = useState('')
  const [voiceLanguage, setVoiceLanguage] = useState('roman_urdu')
  const [recognizedText, setRecognizedText] = useState('')
  const [liveInterimText, setLiveInterimText] = useState('')
  const [sttLatencyMs, setSttLatencyMs] = useState(null)
  const mediaRecorderRef = useRef(null)
  const micStreamRef = useRef(null)
  const speechRecRef = useRef(null)
  const timerRef = useRef(null)
  const chunksRef = useRef([])
  const inFlightVoiceRef = useRef(false)

  useEffect(() => {
    let active = true
    if (navigator.permissions?.query && navigator.mediaDevices?.getUserMedia) {
      navigator.permissions
        .query({ name: 'microphone' })
        .then(async (perm) => {
          if (active && perm.state === 'granted' && !micStreamRef.current) {
            try {
              const s = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
              })
              if (!active) {
                s.getTracks().forEach((t) => t.stop())
                return
              }
              s.getAudioTracks().forEach((t) => {
                t.enabled = false
              })
              micStreamRef.current = s
            } catch {
              // Ignore silent pre-warm failure
            }
          }
        })
        .catch(() => {})
    }
    return () => {
      active = false
      if (timerRef.current) clearInterval(timerRef.current)
      try {
        speechRecRef.current?.stop()
      } catch {
        // Ignore
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop())
        micStreamRef.current = null
      }
    }
  }, [])

  // Chatbot
  const [chatInput, setChatInput] = useState('')
  const [chatHistory, setChatHistory] = useState([
    {
      role: 'assistant',
      text: 'Assalam-o-Alaikum! Main AL JANNAT Store ka AI Business Assistant hoon. Aaj ke udhaar, payments, ya kisi customer ka balance poochiye.',
      mode: 'system',
    },
  ])
  const [chatLoading, setChatLoading] = useState(false)

  // Voice pending new-customer session
  const [pendingVoiceSession, setPendingVoiceSession] = useState(null)
  const [newVoicePhone, setNewVoicePhone] = useState('')

  // Daily report
  const [report, setReport] = useState(null)
  const [reportLoading, setReportLoading] = useState(false)

  const populateDraft = (resData, source) => {
    if (resData.intent === 'balance_query') {
      const cust = resData.matched_customer
      setBalanceReply(
        cust
          ? `${cust.full_name} ka current outstanding balance ${formatPKR(cust.current_balance)} hai (Limit: ${formatPKR(cust.credit_limit)}).`
          : resData.customer_name_detected
          ? `Customer "${resData.customer_name_detected}" database mein maujood nahi hai.`
          : 'Customer identify nahi ho saka. Kripya full name likhen.',
      )
      setPendingVoiceSession(null)
      setDraft(null)
      return
    }
    setBalanceReply(null)

    if (source === 'voice' && resData.new_customer_required && resData.pending_session_token) {
      setPendingVoiceSession({ ...resData, source })
      setNewVoicePhone('')
      setDraft(null)
      return
    }

    setPendingVoiceSession(null)
    setDraft({ ...resData, source })
    setDraftCustomerId(resData.matched_customer?.id ? String(resData.matched_customer.id) : '')
    setDraftType(resData.tx_type || 'credit')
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

  const processVoiceBlob = async (blob, filename = 'voice-entry.webm') => {
    if (inFlightVoiceRef.current) return
    if (!blob || blob.size < 100) {
      setAiError('Recording was empty or too short. Please hold and speak clearly before stopping.')
      return
    }
    inFlightVoiceRef.current = true
    setAiError('')
    setAiSuccess('')
    setAiBusy(true)
    setProcessingStage('Uploading & transcribing speech...')
    try {
      const fd = new FormData()
      fd.append('file', blob, filename)
      fd.append('output_language', voiceLanguage)

      const sttRes = await api.post('/api/ai/transcribe-voice', fd, { timeout: 30000 })
      const { transcript, stt_latency_ms, needs_llm_extraction, draft: localDraft } = sttRes.data

      setRecognizedText(transcript || '')
      setSttLatencyMs(stt_latency_ms || null)

      if (!needs_llm_extraction && localDraft) {
        populateDraft(localDraft, 'voice')
        setProcessingStage('')
      } else if (transcript) {
        setProcessingStage('Extracting customer, type & amount...')
        const extRes = await api.post(
          '/api/ai/parse-text',
          { command: transcript, output_language: voiceLanguage, source: 'voice' },
          { timeout: 25000 },
        )
        const formatted = extRes.data.formatted_transcript || transcript
        setRecognizedText(formatted)
        populateDraft(
          {
            ...extRes.data,
            transcript: formatted,
            output_language: voiceLanguage,
            latency_ms: stt_latency_ms,
          },
          'voice',
        )
        setProcessingStage('')
      } else {
        setProcessingStage('')
        setAiError('Speech was unclear or silent. Please try speaking again.')
      }
    } catch (err) {
      setProcessingStage('')
      setAiError(formatApiError(err))
    } finally {
      inFlightVoiceRef.current = false
      setAiBusy(false)
    }
  }

  const reExtractEditedTranscript = async () => {
    const clean = recognizedText.trim()
    if (!clean || aiBusy) return
    setAiError('')
    setAiBusy(true)
    setProcessingStage('Processing edited text...')
    try {
      const res = await api.post(
        '/api/ai/parse-text',
        { command: clean, output_language: voiceLanguage, source: 'voice' },
        { timeout: 25000 },
      )
      populateDraft(
        { ...res.data, transcript: clean, output_language: voiceLanguage, latency_ms: sttLatencyMs },
        'voice',
      )
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setProcessingStage('')
      setAiBusy(false)
    }
  }

  const handleParseText = async (e) => {
    e?.preventDefault()
    if (!command.trim() || aiBusy) return
    setAiError('')
    setAiSuccess('')
    setAiBusy(true)
    try {
      const res = await api.post('/api/ai/parse-text', { command })
      populateDraft(res.data, 'text')
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setAiBusy(false)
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

  const startRecording = async () => {
    if (recording || aiBusy) return
    setAiError('')
    setAiSuccess('')
    setLiveInterimText('')
    try {
      const stream = await getOrInitMicStream()
      const preferredMime = pickSupportedMime()
      const recorder = new MediaRecorder(stream, {
        ...(preferredMime ? { mimeType: preferredMime } : {}),
        audioBitsPerSecond: 24000,
      })
      chunksRef.current = []
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = async () => {
        if (timerRef.current) {
          clearInterval(timerRef.current)
          timerRef.current = null
        }
        try {
          speechRecRef.current?.stop()
        } catch {
          // Ignore
        }
        stream.getAudioTracks().forEach((t) => {
          t.enabled = false
        })
        const mimeType = preferredMime || recorder.mimeType || 'audio/webm'
        const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : 'webm'
        const blob = new Blob(chunksRef.current, { type: mimeType })
        setLiveInterimText('')
        await processVoiceBlob(blob, `voice-entry.${ext}`)
      }
      mediaRecorderRef.current = recorder
      recorder.start(200)
      setRecordingSeconds(0)
      if (timerRef.current) clearInterval(timerRef.current)
      timerRef.current = setInterval(() => {
        setRecordingSeconds((s) => s + 1)
      }, 1000)
      setRecording(true)

      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition
      if (SpeechRec) {
        try {
          const rec = new SpeechRec()
          rec.continuous = true
          rec.interimResults = true
          rec.lang = voiceLanguage === 'urdu' ? 'ur-PK' : 'en-PK'
          rec.onresult = (ev) => {
            let txt = ''
            for (let i = 0; i < ev.results.length; i++) {
              txt += ev.results[i][0]?.transcript || ''
            }
            if (txt.trim()) setLiveInterimText(txt.trim())
          }
          rec.onerror = () => {}
          speechRecRef.current = rec
          rec.start()
        } catch {
          // Ignore if SpeechRecognition cannot run concurrently
        }
      }
    } catch {
      setAiError('Microphone access unavailable. You can upload an audio file or use AI text entry.')
    }
  }

  const stopRecording = () => {
    if (!recording) return
    setRecording(false)
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    try {
      speechRecRef.current?.stop()
    } catch {
      // Ignore
    }
    setProcessingStage('Finalizing audio...')
    mediaRecorderRef.current?.stop()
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
    setAiBusy(true)
    const fd = new FormData()
    fd.append('file', file)
    try {
      const res = await api.post('/api/ai/parse-receipt', fd)
      populateDraft(res.data, 'image')
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setAiBusy(false)
    }
  }

  const completeNewVoiceCustomer = async (e) => {
    e.preventDefault()
    if (!pendingVoiceSession?.pending_session_token || aiBusy) return
    if (!newVoicePhone.trim()) {
      setAiError('Please enter mobile / WhatsApp number.')
      return
    }
    setAiError('')
    setAiBusy(true)
    setProcessingStage('Saving new customer & resuming voice transaction...')
    try {
      const res = await api.post(
        `/api/ai/voice-pending/${pendingVoiceSession.pending_session_token}/complete-customer`,
        { phone_number: newVoicePhone.trim() },
      )
      const data = res.data
      await onRefresh()
      setPendingVoiceSession(null)
      setNewVoicePhone('')
      setDraft({
        source: 'voice',
        matched_customer: data.customer,
        customer_name_detected: data.customer.full_name,
        customer_phone_display: data.customer.phone_number,
        tx_type: data.tx_type,
        amount: data.amount,
        description: data.description,
        pending_session_token: data.pending_session_token,
      })
      setDraftCustomerId(String(data.customer.id))
      setDraftType(data.tx_type || 'credit')
      setDraftAmount(data.amount != null ? String(data.amount) : '')
      setDraftDesc(data.description || '')
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setProcessingStage('')
      setAiBusy(false)
    }
  }

  const cancelPendingVoice = async () => {
    const token = pendingVoiceSession?.pending_session_token || draft?.pending_session_token
    setPendingVoiceSession(null)
    setDraft(null)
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
    if (!draftCustomerId || !draftAmount) {
      setAiError('Please select a customer and enter a valid PKR amount before confirming.')
      return
    }
    setAiError('')
    setAiBusy(true)
    try {
      const pendingToken = draft?.pending_session_token
      await api.post('/api/transactions', {
        customer_id: Number(draftCustomerId),
        tx_type: draftType,
        amount: Number(draftAmount),
        description: draftDesc || `AI ${draft.source} entry`,
        entry_source: draft.source,
        confirmation_status: 'confirmed',
        send_whatsapp: sendWhatsapp,
      })
      if (pendingToken) {
        try {
          await api.post(`/api/ai/voice-pending/${pendingToken}/mark-completed`)
        } catch {
          // Ignore
        }
      }
      setDraft(null)
      setPendingVoiceSession(null)
      setCommand('')
      setRecognizedText('')
      setAiSuccess('Transaction confirmed & saved to ledger!')
      await onRefresh()
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setAiBusy(false)
    }
  }

  const askChatbot = async (questionText) => {
    const q = (questionText || chatInput).trim()
    if (!q) return
    setChatHistory((prev) => [...prev, { role: 'user', text: q }])
    if (!questionText) setChatInput('')
    setChatLoading(true)
    try {
      const res = await api.post('/api/ai/chatbot', { question: q })
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: res.data.answer, mode: res.data.mode },
      ])
    } catch (err) {
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: `Error: ${formatApiError(err)}`, mode: 'error' },
      ])
    } finally {
      setChatLoading(false)
    }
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
        {!health?.openai_configured && (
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
                disabled={aiBusy}
                type="submit"
                className="btn-primary rounded-full px-4 py-2 text-xs"
              >
                Extract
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

          {/* Voice + Receipt Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-color)]">
            <div className="saas-panel p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--text-main)] block">
                  Fast Voice Entry
                </span>
                <span className="text-[10px] font-semibold text-[var(--accent-primary)]">
                  Low-latency STT
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-full bg-[var(--bg-card)] p-1 border border-[var(--border-color)]">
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
                    className={`rounded-full py-1 text-[11px] font-semibold transition ${
                      voiceLanguage === opt.id
                        ? 'btn-primary'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!recording ? (
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={startRecording}
                    className="btn-primary inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs disabled:opacity-50"
                  >
                    <Mic className="w-3.5 h-3.5" /> Record Voice
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold border"
                    style={{
                      backgroundColor: 'var(--warn-bg)',
                      borderColor: 'var(--warn-border)',
                      color: 'var(--warn-text)',
                    }}
                  >
                    <span className="h-2 w-2 rounded-full bg-current animate-ping" />
                    <Square className="w-3 h-3 fill-current" />
                    <span>
                      Stop ({String(Math.floor(recordingSeconds / 60)).padStart(2, '0')}:
                      {String(recordingSeconds % 60).padStart(2, '0')})
                    </span>
                  </button>
                )}
                <label className="btn-secondary inline-flex items-center gap-1 rounded-full px-3 py-2 text-xs cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> Audio
                  <input type="file" accept="audio/*" onChange={handleAudioUpload} className="hidden" />
                </label>
              </div>
              {recording && (
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold text-[var(--accent-primary)]">
                    Listening now — speak clearly in Urdu, Roman Urdu, or English...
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
            </div>

            <div className="saas-panel p-4 space-y-2">
              <span className="text-xs font-bold text-[var(--text-main)] block">
                Receipt / Bill Vision
              </span>
              <label className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-[var(--accent-primary)]" /> Upload Bill Image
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
                  disabled={aiBusy}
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
                  Mobile / WhatsApp Number *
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
                  disabled={aiBusy}
                  type="submit"
                  className="btn-primary px-5 py-2 rounded-full flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Save Number &amp; Continue</span>
                </button>
              </div>
            </form>
          ) : draft ? (
            <form onSubmit={confirmAndSaveDraft} className="animate-card-enter space-y-3 text-xs">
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
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--text-main)] font-semibold mb-1">Type</label>
                  <select
                    value={draftType}
                    onChange={(e) => setDraftType(e.target.value)}
                    className="saas-input w-full rounded-xl px-3 py-2"
                  >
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
                <span>Send UltraMsg WhatsApp confirmation if opted in</span>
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
                  disabled={aiBusy}
                  type="submit"
                  className="btn-primary px-5 py-2 rounded-full flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Approve &amp; Save</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] py-14 text-center text-xs text-[var(--text-secondary)]">
              Submit a voice recording, receipt image, or Urdu/English command on the left to preview extracted details here.
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Chatbot + Daily AI Report */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chatbot */}
        <div className="saas-card p-6 flex flex-col h-[460px]">
          <div className="flex items-center gap-2 mb-3">
            <Bot className="w-5 h-5 text-[var(--accent-primary)]" />
            <h2 className="text-base font-bold text-[var(--text-main)]">AI Business Chatbot</h2>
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
                  <span className="block text-[10px] text-[var(--text-secondary)] mt-1">
                    Source: {m.mode}
                  </span>
                )}
              </div>
            ))}
            {chatLoading && (
              <p className="text-xs text-[var(--text-secondary)]">Querying verified database...</p>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              askChatbot()
            }}
            className="flex gap-2"
          >
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask in Urdu, Roman Urdu or English..."
              className="saas-input flex-1 rounded-full px-4 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={chatLoading}
              className="btn-primary rounded-full px-4 py-2 text-xs flex items-center gap-1"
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
