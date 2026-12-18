import React, { useEffect, useState, useCallback } from 'react'
import {
  MessageSquare,
  Send,
  RefreshCw,
  PauseCircle,
  PlayCircle,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
} from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR, formatDatePK } from '../utils/format'

export default function WhatsAppView({ onRefreshGlobal }) {
  const [data, setData] = useState(null)
  const [instanceStatus, setInstanceStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeType, setNoticeType] = useState('info')

  const loadDashboard = useCallback(async () => {
    setLoading(true)
    try {
      const [dashResult, statusResult] = await Promise.allSettled([
        api.get('/api/whatsapp/dashboard', { timeout: 15000 }),
        api.get('/api/whatsapp/instance-status', { timeout: 8000 }),
      ])
      if (dashResult.status === 'fulfilled') {
        setData(dashResult.value.data)
      } else {
        setNoticeType('error')
        setNotice(formatApiError(dashResult.reason))
      }
      if (statusResult.status === 'fulfilled') {
        setInstanceStatus(statusResult.value.data)
      } else {
        setInstanceStatus({
          configured: true,
          account_status: 'unreachable',
          detail: 'Could not reach UltraMsg status endpoint; message logs remain available.',
        })
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadDashboard()
  }, [loadDashboard])

  const runAction = async (fn, successMsg) => {
    setBusy(true)
    setNotice('')
    try {
      const res = await fn()
      setNoticeType('success')
      setNotice(typeof successMsg === 'function' ? successMsg(res?.data) : successMsg)
      await loadDashboard()
      await onRefreshGlobal?.()
    } catch (err) {
      setNoticeType('error')
      setNotice(formatApiError(err))
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return (
      <div className="saas-card p-8 text-center text-[var(--text-secondary)] text-xs space-y-3">
        <p>{loading ? 'Loading UltraMsg Dashboard...' : notice || 'Unable to load WhatsApp dashboard.'}</p>
        {!loading && (
          <button
            type="button"
            onClick={loadDashboard}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        )}
      </div>
    )
  }

  const { stats, settings, outstanding_customers: outstanding, logs, configured } = data

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-[var(--text-main)]">
            UltraMsg WhatsApp Notifications
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Primary WhatsApp gateway • Consent-checked • Rate-limited bulk queue • Honest delivery status
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runAction(
                () => api.post('/api/whatsapp/send-all-reminders'),
                'Queued & processed rate-limited reminders for opted-in customers.',
              )
            }
            className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs shadow-sm"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Send All Pending Reminders</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runAction(
                () => api.post('/api/whatsapp/retry-failed'),
                (d) =>
                  `Retried ${d?.retried ?? 0} failed message(s); ${d?.succeeded ?? 0} submitted successfully.`,
              )
            }
            className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            <span>Retry Failed</span>
          </button>
          {settings.pause_all_automated ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(() => api.post('/api/whatsapp/resume-all'), 'Automated reminders resumed.')
              }
              className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold border"
              style={{
                backgroundColor: 'var(--success-bg)',
                borderColor: 'var(--success-border)',
                color: 'var(--success-text)',
              }}
            >
              <PlayCircle className="w-3.5 h-3.5" /> Resume All
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(() => api.post('/api/whatsapp/pause-all'), 'All automated reminders paused.')
              }
              className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs"
            >
              <PauseCircle className="w-3.5 h-3.5" /> Pause All
            </button>
          )}
        </div>
      </div>

      {configured && instanceStatus && instanceStatus.account_status !== 'authenticated' && (
        <div
          role="status"
          className="rounded-xl border p-4 text-xs flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'var(--warn-bg)',
            borderColor: 'var(--warn-border)',
            color: 'var(--warn-text)',
          }}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <div>
              <p className="font-bold">
                UltraMsg Session Status:{' '}
                <span className="uppercase">{instanceStatus.account_status}</span>
              </p>
              <p className="mt-0.5 opacity-90">
                {instanceStatus.account_status === 'qr' ||
                instanceStatus.account_status === 'standby'
                  ? 'Open your UltraMsg dashboard (ultramsg.com) and link/scan your WhatsApp device so live messages can be delivered.'
                  : instanceStatus.detail || 'Verify your UltraMsg instance connection.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadDashboard}
            className="btn-secondary rounded-full px-3.5 py-1.5 text-[11px] shrink-0"
          >
            Refresh Status
          </button>
        </div>
      )}

      {!configured && (
        <div
          role="status"
          className="rounded-xl border p-4 text-xs flex items-start gap-3"
          style={{
            backgroundColor: 'var(--warn-bg)',
            borderColor: 'var(--warn-border)',
            color: 'var(--warn-text)',
          }}
        >
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <div>
            <p className="font-bold">UltraMsg Credentials Not Configured</p>
            <p className="mt-0.5 opacity-90">
              Set <code className="px-1 rounded border border-current/25">ULTRAMSG_INSTANCE_ID</code>{' '}
              and <code className="px-1 rounded border border-current/25">ULTRAMSG_TOKEN</code> in{' '}
              <code className="px-1 rounded border border-current/25">.env</code> to send live
              WhatsApp messages. Send attempts are logged honestly as Failed so you can retry once
              configured.
            </p>
          </div>
        </div>
      )}

      {notice && (
        <div
          role={noticeType === 'error' ? 'alert' : 'status'}
          className="rounded-xl border px-4 py-2.5 text-xs flex items-center gap-2"
          style={
            noticeType === 'error'
              ? {
                  backgroundColor: 'var(--danger-bg)',
                  borderColor: 'var(--danger-border)',
                  color: 'var(--danger-text)',
                }
              : {
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-main)',
                }
          }
        >
          {noticeType === 'error' ? (
            <XCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
          )}
          <span>{notice}</span>
        </div>
      )}

      {/* Metrics Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
        <StatBox label="Total Messages" value={stats.total_messages} />
        <StatBox label="Submitted" value={stats.submitted_messages} tone="warn" />
        <StatBox label="Delivered" value={stats.delivered_messages} tone="success" />
        <StatBox label="Failed" value={stats.failed_messages} tone="danger" />
        <StatBox label="Pending Reminders" value={stats.pending_reminders} />
        <StatBox label="Outstanding Accts" value={stats.customers_with_outstanding} />
        <StatBox
          label="Last Message"
          value={stats.last_message_date ? formatDatePK(stats.last_message_date) : 'Never'}
        />
      </div>

      {/* Automation Settings */}
      <div className="saas-card p-5 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-6">
          <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)] font-medium">
            <input
              type="checkbox"
              checked={settings.monthly_reminder_enabled}
              onChange={(e) =>
                runAction(() =>
                  api.patch('/api/whatsapp/settings', {
                    monthly_reminder_enabled: e.target.checked,
                  }),
                )
              }
            />
            <span>Monthly Reminder (1st of Month, Asia/Karachi)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)] font-medium">
            <input
              type="checkbox"
              checked={settings.daily_reminder_enabled}
              onChange={(e) =>
                runAction(() =>
                  api.patch('/api/whatsapp/settings', {
                    daily_reminder_enabled: e.target.checked,
                  }),
                )
              }
            />
            <span>Daily Reminder Until Paid (Opt-In Customers)</span>
          </label>
        </div>
        <span className="text-[var(--text-secondary)]">
          Rate Limit: {settings.rate_limit_seconds}s / message
        </span>
      </div>

      {/* Customers with Outstanding + Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="saas-card p-5">
          <h2 className="text-sm font-bold text-[var(--text-main)] mb-3">
            Outstanding Reminder Queue
          </h2>
          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {outstanding.map((c) => (
              <div
                key={c.id}
                className="rounded-xl bg-[var(--bg-main)] border border-[var(--border-color)] p-3 text-xs flex items-center justify-between gap-2"
              >
                <div>
                  <p className="font-bold text-[var(--text-main)]">{c.full_name}</p>
                  <p className="text-[var(--text-secondary)]">{c.whatsapp_number}</p>
                  <p className="font-bold mt-0.5 text-[var(--accent-primary)]">
                    {formatPKR(c.current_balance)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy || !c.whatsapp_consent}
                  onClick={() =>
                    runAction(
                      () =>
                        api.post('/api/whatsapp/send-reminder', {
                          customer_id: c.id,
                          message_type: 'manual_reminder',
                        }),
                      `Reminder processed for ${c.full_name}`,
                    )
                  }
                  className={
                    c.whatsapp_consent
                      ? 'btn-primary rounded-full px-3 py-1.5 text-[11px] disabled:opacity-50'
                      : 'btn-secondary rounded-full px-3 py-1.5 text-[11px] opacity-60 cursor-not-allowed'
                  }
                  title={!c.whatsapp_consent ? 'Customer has not opted in' : 'Send Reminder'}
                >
                  {c.whatsapp_consent ? 'Send Reminder' : 'No Consent'}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="saas-card p-5 lg:col-span-2 min-w-0 overflow-x-auto">
          <div className="flex items-center gap-2 mb-3">
            <MessageSquare className="w-4 h-4 text-[var(--accent-primary)]" />
            <h2 className="text-sm font-bold text-[var(--text-main)]">UltraMsg Message Logs</h2>
          </div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-color)] text-[var(--text-secondary)] uppercase">
                <th className="py-2 pr-3">Customer</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Phone</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Provider ID</th>
                <th className="py-2 pr-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-color)]">
              {logs.map((l) => {
                const isDelivered = l.status === 'delivered' || l.status === 'read'
                const isSubmitted = l.status === 'submitted'
                const isFailed = l.status === 'failed'
                return (
                  <tr key={l.id} className="hover:bg-[var(--bg-hover)]/50">
                    <td className="py-2.5 pr-3 font-semibold text-[var(--text-main)]">
                      {l.customer_name}
                    </td>
                    <td className="py-2.5 pr-3 text-[var(--text-secondary)]">{l.message_type}</td>
                    <td className="py-2.5 pr-3 text-[var(--text-secondary)]">
                      {l.recipient_phone}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border"
                        style={{
                          backgroundColor: isDelivered
                            ? 'var(--success-bg)'
                            : isSubmitted
                            ? 'var(--warn-bg)'
                            : isFailed
                            ? 'var(--danger-bg)'
                            : 'var(--bg-secondary)',
                          borderColor: isDelivered
                            ? 'var(--success-border)'
                            : isSubmitted
                            ? 'var(--warn-border)'
                            : isFailed
                            ? 'var(--danger-border)'
                            : 'var(--border-color)',
                          color: isDelivered
                            ? 'var(--success-text)'
                            : isSubmitted
                            ? 'var(--warn-text)'
                            : isFailed
                            ? 'var(--danger-text)'
                            : 'var(--text-secondary)',
                        }}
                      >
                        {isDelivered ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : isFailed ? (
                          <XCircle className="w-3 h-3" />
                        ) : (
                          <Clock className="w-3 h-3" />
                        )}
                        {l.status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-[var(--text-secondary)]">
                      {l.provider_message_id || '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-[var(--text-secondary)] max-w-[220px] truncate">
                      {l.error_message || l.message_body}
                    </td>
                  </tr>
                )
              })}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-[var(--text-secondary)]">
                    No WhatsApp messages sent yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

function StatBox({ label, value, tone }) {
  const color =
    tone === 'success'
      ? 'var(--success-text)'
      : tone === 'danger'
      ? 'var(--danger-text)'
      : tone === 'warn'
      ? 'var(--warn-text)'
      : 'var(--text-main)'
  return (
    <div className="saas-card saas-card-hover animate-card-enter p-3.5">
      <span className="text-[10px] uppercase tracking-wider text-[var(--text-secondary)] font-semibold block">
        {label}
      </span>
      <span className="text-lg font-extrabold mt-1 block" style={{ color }}>
        {value}
      </span>
    </div>
  )
}
