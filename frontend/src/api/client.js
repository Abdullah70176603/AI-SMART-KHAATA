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
  return err?.message || 'Request failed'
}

export default api
