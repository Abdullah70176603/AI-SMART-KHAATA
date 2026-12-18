import React, { useState, useRef } from 'react'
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
} from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'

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
  const [aiBusy, setAiBusy] = useState(false)
  const [balanceReply, setBalanceReply] = useState(null)

  // Voice recording
  const [recording, setRecording] = useState(false)
  const [voiceLanguage, setVoiceLanguage] = useState('roman_urdu')
  const mediaRecorderRef = useRef(null)
  const chunksRef = useRef([])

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

  // Daily report
  const [report, setReport] = useState(null)
  const [reportLoading, setReportLoading] = useState(false)

  const populateDraft = (resData, source) => {
    if (resData.intent === 'balance_query') {
      const cust = resData.matched_customer
      setBalanceReply(
        cust
          ? `${cust.full_name} ka current outstanding balance ${formatPKR(cust.current_balance)} hai (Limit: ${formatPKR(cust.credit_limit)}).`
          : 'Customer identify nahi ho saka. Kripya full name likhen.',
      )
      setDraft(null)
      return
    }
    setBalanceReply(null)
    setDraft({ ...resData, source })
    setDraftCustomerId(resData.matched_customer?.id ? String(resData.matched_customer.id) : '')
    setDraftType(resData.tx_type || 'credit')
    setDraftAmount(resData.amount || resData.total_amount ? String(resData.amount || resData.total_amount) : '')
    setDraftDesc(resData.description || '')
  }

  const handleParseText = async (e) => {
    e?.preventDefault()
    if (!command.trim()) return
    setAiError('')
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

  const startRecording = async () => {
    setAiError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : undefined
      const recorder = new MediaRecorder(stream, {
        ...(preferredMime ? { mimeType: preferredMime } : {}),
        audioBitsPerSecond: 24000,
      })
      chunksRef.current = []
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        const blob = new Blob(chunksRef.current, { type: preferredMime || 'audio/webm' })
        const fd = new FormData()
        fd.append('file', blob, 'voice-entry.webm')
        fd.append('output_language', voiceLanguage)
        setAiBusy(true)
        try {
          const res = await api.post('/api/ai/parse-voice', fd)
          populateDraft(res.data, 'voice')
        } catch (err) {
          setAiError(formatApiError(err))
        } finally {
          setAiBusy(false)
        }
      }
      mediaRecorderRef.current = recorder
      recorder.start(250)
      setRecording(true)
    } catch {
      setAiError('Microphone access unavailable. You can upload an audio file or use AI text entry.')
    }
  }

  const stopRecording = () => {
    mediaRecorderRef.current?.stop()
    setRecording(false)
  }

  const handleAudioUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setAiError('')
    setAiBusy(true)
    const fd = new FormData()
    fd.append('file', file)
    fd.append('output_language', voiceLanguage)
    try {
      const res = await api.post('/api/ai/parse-voice', fd)
      populateDraft(res.data, 'voice')
    } catch (err) {
      setAiError(formatApiError(err))
    } finally {
      setAiBusy(false)
    }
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

  const confirmAndSaveDraft = async (e) => {
    e.preventDefault()
    if (!draftCustomerId || !draftAmount) {
      setAiError('Please select a customer and enter a valid PKR amount before confirming.')
      return
    }
    setAiError('')
    setAiBusy(true)
    try {
      await api.post('/api/transactions', {
        customer_id: Number(draftCustomerId),
        tx_type: draftType,
        amount: Number(draftAmount),
        description: draftDesc || `AI ${draft.source} entry`,
        entry_source: draft.source,
        confirmation_status: 'confirmed',
        send_whatsapp: sendWhatsapp,
      })
      setDraft(null)
      setCommand('')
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
          <h1 className="font-display-heading text-2xl text-white">AI INTELLIGENCE STUDIO</h1>
          <p className="text-xs text-stone-400">
            Voice, Receipt Vision &amp; Urdu/English Text Entry — Always verified by owner before saving.
          </p>
        </div>
        {!health?.openai_configured && (
          <div className="rounded-full bg-amber-500/15 border border-amber-400/40 px-4 py-1.5 text-xs text-amber-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4" />
            <span>OpenAI key unset — Text &amp; Chatbot use verified deterministic fallback; Voice/Vision require key.</span>
          </div>
        )}
      </div>

      {aiError && (
        <div className="rounded-xl bg-[#dc2626]/20 border border-[#dc2626] px-4 py-3 text-xs text-red-100">
          {aiError}
        </div>
      )}

      {/* Row 1: Smart Entry + Verification Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="luxury-card p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-amber-400" />
            <h2 className="font-display-heading text-base text-white">
              VOICE, RECEIPT &amp; NATURAL TEXT ENTRY
            </h2>
          </div>

          {/* Text Command */}
          <form onSubmit={handleParseText} className="space-y-2">
            <label className="text-xs text-stone-300 block">
              Natural Command (Urdu / Roman Urdu / English)
            </label>
            <div className="flex gap-2">
              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder='e.g., "Shahmeer ke account mein 500 rupay ka udhaar add kar do"'
                className="flex-1 rounded-full bg-[#0f0b0a] border border-white/10 px-4 py-2.5 text-xs text-white"
              />
              <button
                disabled={aiBusy}
                type="submit"
                className="rounded-full bg-white text-[#0f0b0a] px-4 py-2 text-xs font-bold hover:bg-amber-50"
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
                  className="text-[11px] px-2.5 py-1 rounded-full bg-white/5 hover:bg-white/10 text-stone-300"
                >
                  {p}
                </button>
              ))}
            </div>
          </form>

          {/* Voice + Receipt Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/10">
            <div className="rounded-xl bg-white/[0.03] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white block">Fast Voice Entry</span>
                <span className="text-[10px] text-amber-300">Low-latency STT</span>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-full bg-[#0f0b0a] p-1 border border-white/10">
                {[
                  { id: 'roman_urdu', label: 'Roman Urdu' },
                  { id: 'english', label: 'English' },
                  { id: 'urdu', label: 'اردو' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setVoiceLanguage(opt.id)}
                    className={`rounded-full py-1 text-[11px] font-semibold transition ${
                      voiceLanguage === opt.id
                        ? 'bg-[#b91c1c] text-white'
                        : 'text-stone-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {!recording ? (
                  <button
                    type="button"
                    onClick={startRecording}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#b91c1c] hover:bg-[#7b1110] px-3.5 py-2 text-xs font-bold text-white"
                  >
                    <Mic className="w-3.5 h-3.5" /> Record Voice
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="inline-flex items-center gap-1.5 rounded-full bg-amber-500 text-black px-3.5 py-2 text-xs font-bold animate-pulse"
                  >
                    <Square className="w-3.5 h-3.5" /> Stop &amp; Extract
                  </button>
                )}
                <label className="inline-flex items-center gap-1 rounded-full bg-white/10 hover:bg-white/20 px-3 py-2 text-xs text-stone-200 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> Audio
                  <input type="file" accept="audio/*" onChange={handleAudioUpload} className="hidden" />
                </label>
              </div>
            </div>

            <div className="rounded-xl bg-white/[0.03] p-4 space-y-2">
              <span className="text-xs font-bold text-white block">Receipt / Bill Vision</span>
              <label className="inline-flex items-center gap-1.5 rounded-full bg-white text-[#0f0b0a] hover:bg-amber-50 px-4 py-2 text-xs font-bold cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-[#b91c1c]" /> Upload Bill Image
                <input type="file" accept="image/*" onChange={handleReceiptUpload} className="hidden" />
              </label>
              <p className="text-[11px] text-stone-400">Extracts items, prices &amp; total PKR.</p>
            </div>
          </div>

          {balanceReply && (
            <div className="rounded-xl bg-emerald-500/15 border border-emerald-400/40 p-4 text-xs text-emerald-100">
              {balanceReply}
            </div>
          )}
        </div>

        {/* Owner Confirmation Preview Panel */}
        <div className="luxury-card p-6">
          <h2 className="font-display-heading text-base text-white mb-1">
            OWNER CONFIRMATION PREVIEW
          </h2>
          <p className="text-xs text-stone-400 mb-4">
            AI never modifies balances automatically. Review and approve below.
          </p>

          {draft ? (
            <form onSubmit={confirmAndSaveDraft} className="space-y-3 text-xs">
              {draft.transcript && (
                <div className="rounded-lg bg-white/5 p-2.5 text-stone-300 space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-stone-400">
                    <span className="font-bold text-amber-300 uppercase">
                      Transcript ({draft.output_language?.replace('_', ' ') || 'voice'})
                    </span>
                    {draft.latency_ms && <span>{draft.latency_ms} ms</span>}
                  </div>
                  <p>{draft.transcript}</p>
                </div>
              )}
              {draft.items?.length > 0 && (
                <div className="rounded-lg bg-white/5 p-2.5 space-y-1">
                  <span className="font-bold text-amber-300 block">Extracted Bill Items:</span>
                  {draft.items.map((it, idx) => (
                    <div key={idx} className="flex justify-between text-stone-300">
                      <span>
                        {it.name} (x{it.quantity || 1})
                      </span>
                      <span>{formatPKR(it.price)}</span>
                    </div>
                  ))}
                </div>
              )}
              <div>
                <label className="block text-stone-300 mb-1">Customer *</label>
                <select
                  required
                  value={draftCustomerId}
                  onChange={(e) => setDraftCustomerId(e.target.value)}
                  className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                >
                  <option value="">Select Matched Customer</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.full_name} (Bal: {formatPKR(c.current_balance)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-stone-300 mb-1">Type</label>
                  <select
                    value={draftType}
                    onChange={(e) => setDraftType(e.target.value)}
                    className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                  >
                    <option value="credit">Credit (Udhaar)</option>
                    <option value="payment">Payment Received</option>
                  </select>
                </div>
                <div>
                  <label className="block text-stone-300 mb-1">Amount (PKR) *</label>
                  <input
                    required
                    type="number"
                    min="1"
                    step="0.01"
                    value={draftAmount}
                    onChange={(e) => setDraftAmount(e.target.value)}
                    className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white font-bold"
                  />
                </div>
              </div>
              <div>
                <label className="block text-stone-300 mb-1">Description</label>
                <input
                  value={draftDesc}
                  onChange={(e) => setDraftDesc(e.target.value)}
                  className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                />
              </div>
              <label className="flex items-center gap-2 text-stone-300">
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
                  onClick={() => setDraft(null)}
                  className="px-4 py-2 rounded-full bg-white/10 text-stone-200 font-semibold"
                >
                  Discard
                </button>
                <button
                  disabled={aiBusy}
                  type="submit"
                  className="px-5 py-2 rounded-full bg-white text-[#0f0b0a] font-bold flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#b91c1c]" />
                  Approve &amp; Save
                </button>
              </div>
            </form>
          ) : (
            <div className="rounded-xl border border-dashed border-white/15 py-14 text-center text-xs text-stone-400">
              Submit a voice recording, receipt image, or Urdu/English command on the left to preview extracted details here.
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Chatbot + Daily AI Report */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chatbot */}
        <div className="luxury-card p-6 flex flex-col h-[460px]">
          <div className="flex items-center gap-2 mb-3">
            <Bot className="w-5 h-5 text-amber-400" />
            <h2 className="font-display-heading text-base text-white">AI BUSINESS CHATBOT</h2>
          </div>

          <div className="flex flex-wrap gap-1.5 mb-3">
            {CHAT_QUICK_QUESTIONS.map((q) => (
              <button
                key={q}
                onClick={() => askChatbot(q)}
                className="text-[11px] px-2.5 py-1 rounded-full bg-white/5 hover:bg-white/10 text-amber-200"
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
                    ? 'ml-auto bg-[#b91c1c] text-white'
                    : 'bg-white/[0.06] text-stone-200 border border-white/10'
                }`}
              >
                <p className="whitespace-pre-wrap">{m.text}</p>
                {m.mode && m.role === 'assistant' && (
                  <span className="block text-[10px] text-stone-400 mt-1">Source: {m.mode}</span>
                )}
              </div>
            ))}
            {chatLoading && <p className="text-xs text-stone-400">Querying verified database...</p>}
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
              className="flex-1 rounded-full bg-[#0f0b0a] border border-white/10 px-4 py-2 text-xs text-white"
            />
            <button
              type="submit"
              disabled={chatLoading}
              className="rounded-full bg-white text-[#0f0b0a] px-4 py-2 text-xs font-bold flex items-center gap-1"
            >
              <Send className="w-3.5 h-3.5" /> Ask
            </button>
          </form>
        </div>

        {/* Daily Report */}
        <div className="luxury-card p-6 flex flex-col justify-between h-[460px]">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-amber-400" />
                <h2 className="font-display-heading text-base text-white">AI DAILY BUSINESS REPORT</h2>
              </div>
              <button
                onClick={fetchDailyReport}
                disabled={reportLoading}
                className="rounded-full bg-white text-[#0f0b0a] px-4 py-1.5 text-xs font-bold"
              >
                {reportLoading ? 'Generating...' : 'Generate Report'}
              </button>
            </div>

            {report ? (
              <div className="space-y-3 text-xs overflow-y-auto max-h-[340px] pr-1">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-white/[0.04] p-3">
                    <span className="text-stone-400 block">Daily Credit</span>
                    <span className="font-bold text-red-300 text-sm">
                      {formatPKR(report.daily_credit)}
                    </span>
                  </div>
                  <div className="rounded-xl bg-white/[0.04] p-3">
                    <span className="text-stone-400 block">Daily Payments</span>
                    <span className="font-bold text-emerald-400 text-sm">
                      {formatPKR(report.daily_payments)}
                    </span>
                  </div>
                  <div className="rounded-xl bg-white/[0.04] p-3">
                    <span className="text-stone-400 block">Outstanding</span>
                    <span className="font-bold text-amber-300 text-sm">
                      {formatPKR(report.outstanding_balance)}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3 text-stone-200 whitespace-pre-wrap leading-relaxed">
                  {report.narrative}
                </div>

                {report.suggested_actions?.length > 0 && (
                  <div className="rounded-xl bg-amber-500/10 border border-amber-400/25 p-3">
                    <span className="font-bold text-amber-300 block mb-1">Suggested Actions</span>
                    <ul className="list-disc pl-4 space-y-1 text-stone-200">
                      {report.suggested_actions.map((a, i) => (
                        <li key={i}>{a}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-20 text-xs text-stone-400">
                Click &ldquo;Generate Report&rdquo; to compile verified database totals, limit alerts, unusual spikes, and suggested shopkeeper actions.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
