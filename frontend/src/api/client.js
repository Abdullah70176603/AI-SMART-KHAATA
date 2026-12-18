import axios from 'axios'

// Unified Vercel deployment & Vite dev proxy both serve /api/* on the same origin
const api = axios.create({
  baseURL: '',
  timeout: 30000,
})

export const formatApiError = (err) => {
  const detail = err?.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return detail.map((d) => d.msg || JSON.stringify(d)).join(', ')
  const msg = String(err?.message || '').toLowerCase()
  if (
    err?.code === 'ECONNABORTED' ||
    err?.code === 'ERR_CANCELED' ||
    err?.name === 'CanceledError' ||
    err?.name === 'AbortError' ||
    msg.includes('timeout') ||
    msg.includes('aborted') ||
    msg.includes('canceled')
  ) {
    return 'Request timed out waiting for AI service. Please try a shorter recording or use AI Text Entry.'
  }
  return err?.message || 'Request failed'
}

export default api
