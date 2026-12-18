import { Readable } from 'node:stream'
import { HttpError } from './router.js'

const MAX_JSON_BYTES = 2 * 1024 * 1024 // 2 MB
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 // 20 MB

export async function readRawBody(req, limitBytes = MAX_JSON_BYTES) {
  if (Buffer.isBuffer(req.rawBody)) {
    if (req.rawBody.length > limitBytes) throw new HttpError(413, 'Request payload too large.')
    return req.rawBody
  }
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > limitBytes) throw new HttpError(413, 'Request payload too large.')
    return req.body
  }
  if (typeof req.body === 'string') {
    const buf = Buffer.from(req.body, 'utf8')
    if (buf.length > limitBytes) throw new HttpError(413, 'Request payload too large.')
    return buf
  }
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object') {
    const buf = Buffer.from(JSON.stringify(req.body), 'utf8')
    if (buf.length > limitBytes) throw new HttpError(413, 'Request payload too large.')
    return buf
  }

  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > limitBytes) {
      throw new HttpError(413, 'Request payload too large.')
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export async function parseJsonBody(req) {
  // Vercel Node.js Serverless runtime pre-parses application/json onto req.body
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      const txt = req.body.toString('utf8').trim()
      if (!txt) return {}
      try {
        return JSON.parse(txt)
      } catch {
        throw new HttpError(400, 'Invalid JSON request body.')
      }
    }
    if (typeof req.body === 'string') {
      const txt = req.body.trim()
      if (!txt) return {}
      try {
        return JSON.parse(txt)
      } catch {
        throw new HttpError(400, 'Invalid JSON request body.')
      }
    }
    if (typeof req.body === 'object') {
      return req.body
    }
  }

  const raw = await readRawBody(req, MAX_JSON_BYTES)
  if (!raw.length) return {}
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw new HttpError(400, 'Invalid JSON request body.')
  }
}

export async function parseMultipartBody(req) {
  const contentType = req.headers['content-type'] || ''
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new HttpError(400, 'Expected multipart/form-data request.')
  }
  const raw = await readRawBody(req, MAX_UPLOAD_BYTES)
  const webReq = new Request('http://localhost/upload', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: raw,
  })
  let form
  try {
    form = await webReq.formData()
  } catch {
    throw new HttpError(400, 'Malformed multipart/form-data payload.')
  }

  const fields = {}
  const files = {}
  for (const [key, value] of form.entries()) {
    if (value && typeof value === 'object' && typeof value.arrayBuffer === 'function') {
      const buf = Buffer.from(await value.arrayBuffer())
      files[key] = {
        buffer: buf,
        filename: value.name || 'upload.bin',
        mimeType: value.type || 'application/octet-stream',
      }
    } else {
      fields[key] = String(value)
    }
  }
  return { fields, files }
}

// Keep Readable import available if streaming needed
void Readable
