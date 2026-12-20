import { getSettings, toIsoLocal } from '../config.js'
import { parseJsonBody, parseMultipartBody } from '../http/body.js'
import { HttpError } from '../http/router.js'
import {
  answerBusinessChatbot,
  cancelPendingVoiceSession,
  completePendingVoiceCustomer,
  extractReceiptFromImage,
  extractTransactionFromText,
  generateDailyBusinessReport,
  getOpenAiQuotaState,
  markPendingVoiceCompleted,
  runShopManagerConversation,
  transcribeAndExtractVoice,
  transcribeVoiceOnly,
} from '../services/aiService.js'
import { validateTextIn } from '../validators.js'

export function registerAiRoutes(router, db) {
  router.get('/api/ai/status', async () => {
    const s = getSettings()
    const quota = getOpenAiQuotaState()
    const sttStatus = s.groq_configured
      ? 'groq_active'
      : !s.openai_configured
        ? 'key_missing'
        : quota.exhausted
          ? 'quota_exhausted'
          : 'openai_active'
    return {
      status: 200,
      body: {
        openai_configured: s.openai_configured,
        openai_quota_exhausted: quota.exhausted,
        openai_quota_code: quota.code,
        groq_configured: s.groq_configured,
        stt_provider: s.stt_provider,
        stt_status: sttStatus,
        text_model: s.OPENAI_TEXT_MODEL,
        vision_model: s.OPENAI_VISION_MODEL,
        stt_model: s.groq_configured ? s.GROQ_STT_MODEL : s.OPENAI_STT_MODEL,
      },
    }
  })

  router.post('/api/ai/parse-text', async (req) => {
    const body = await parseJsonBody(req)
    const command = validateTextIn(body, 'command')
    return {
      status: 200,
      body: await extractTransactionFromText(db, command, {
        source: body.source || 'text',
        outputLanguage: body.output_language || null,
      }),
    }
  })

  router.post('/api/ai/voice-pending/:session_token/complete-customer', async (req, ctx) => {
    const body = await parseJsonBody(req)
    const phone = typeof body.phone_number === 'string' ? body.phone_number.trim() : ''
    if (phone.length < 7 || phone.length > 32) {
      throw new HttpError(422, 'phone_number must be between 7 and 32 characters.')
    }
    return {
      status: 200,
      body: await completePendingVoiceCustomer(db, ctx.params.session_token, phone),
    }
  })

  router.post('/api/ai/voice-pending/:session_token/cancel', async (_req, ctx) => {
    return {
      status: 200,
      body: await cancelPendingVoiceSession(db, ctx.params.session_token),
    }
  })

  router.post('/api/ai/voice-pending/:session_token/mark-completed', async (_req, ctx) => {
    return {
      status: 200,
      body: await markPendingVoiceCompleted(db, ctx.params.session_token),
    }
  })

  router.post('/api/ai/transcribe-voice', async (req) => {
    const { fields, files } = await parseMultipartBody(req)
    const file = files.file
    if (!file) throw new HttpError(422, 'Audio file field "file" is required.')
    return {
      status: 200,
      body: await transcribeVoiceOnly(
        db,
        file.buffer,
        file.filename || 'recording.webm',
        fields.output_language || 'roman_urdu',
        file.mimeType || 'audio/webm',
      ),
    }
  })

  router.post('/api/ai/parse-voice', async (req) => {
    const { fields, files } = await parseMultipartBody(req)
    const file = files.file
    if (!file) throw new HttpError(422, 'Audio file field "file" is required.')
    return {
      status: 200,
      body: await transcribeAndExtractVoice(
        db,
        file.buffer,
        file.filename || 'recording.webm',
        fields.output_language || 'roman_urdu',
        file.mimeType || 'audio/webm',
      ),
    }
  })

  router.post('/api/ai/parse-receipt', async (req) => {
    const { files } = await parseMultipartBody(req)
    const file = files.file
    if (!file) throw new HttpError(422, 'Image file field "file" is required.')
    return {
      status: 200,
      body: await extractReceiptFromImage(db, file.buffer, file.mimeType || 'image/jpeg'),
    }
  })

  router.post('/api/ai/chatbot', async (req) => {
    const body = await parseJsonBody(req)
    const question = validateTextIn(body, 'question')
    return { status: 200, body: await answerBusinessChatbot(db, question) }
  })

  router.post('/api/ai/shop-manager', async (req) => {
    const body = await parseJsonBody(req)
    const message = validateTextIn(body, 'message')
    return {
      status: 200,
      body: await runShopManagerConversation(db, {
        message,
        history: Array.isArray(body.history) ? body.history : [],
        language: body.language || 'auto',
      }),
    }
  })

  router.get('/api/ai/daily-report', async () => {
    return { status: 200, body: await generateDailyBusinessReport(db) }
  })

  router.get('/api/ai/activity-logs', async (_req, ctx) => {
    const limit = Math.max(1, Math.min(200, Number(ctx.query.get('limit') || 30)))
    const { rows } = await db.query(
      `SELECT * FROM ai_activity_logs ORDER BY created_at DESC, id DESC LIMIT $1`,
      [limit],
    )
    return {
      status: 200,
      body: rows.map((l) => ({
        id: Number(l.id),
        feature: l.feature,
        input_summary: l.input_summary,
        output_summary: l.output_summary,
        model_used: l.model_used,
        status: l.status,
        created_at: toIsoLocal(l.created_at),
      })),
    }
  })
}
