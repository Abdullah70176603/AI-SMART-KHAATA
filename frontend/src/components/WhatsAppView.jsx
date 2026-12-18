import React, { useEffect, useState, useCallback } from 'react'
import {
  MessageSquare,
  Send,
  RefreshCw,
  PauseCircle,
  PlayCircle,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR, formatDatePK } from '../utils/format'

export default function WhatsAppView({ onRefreshGlobal }) {
  const [data, setData] = useState(null)
  const [instanceStatus, setInstanceStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const loadDashboard = useCallback(async () => {
    try {
      const [res, stRes] = await Promise.all([
        api.get('/api/whatsapp/dashboard'),
        api.get('/api/whatsapp/instance-status'),
      ])
      setData(res.data)
      setInstanceStatus(stRes.data)
    } catch (err) {
      setNotice(formatApiError(err))
    }
  }, [])

  useEffect(() => {
    loadDashboard()
  }, [loadDashboard])

  const runAction = async (fn, successMsg) => {
    setBusy(true)
    setNotice('')
    try {
      await fn()
      if (successMsg) setNotice(successMsg)
      await loadDashboard()
      await onRefreshGlobal?.()
    } catch (err) {
      setNotice(formatApiError(err))
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return <div className="luxury-card p-8 text-center text-stone-400 text-xs">Loading UltraMsg Dashboard...</div>
  }

  const { stats, settings, outstanding_customers: outstanding, logs, configured } = data

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display-heading text-2xl text-white">
            ULTRAMSG WHATSAPP NOTIFICATIONS
          </h1>
          <p className="text-xs text-stone-400">
            Primary WhatsApp gateway • Consent-checked • Rate-limited bulk queue • Honest delivery status
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            disabled={busy}
            onClick={() =>
              runAction(
                () => api.post('/api/whatsapp/send-all-reminders'),
                'Queued & processed rate-limited reminders for opted-in customers.',
              )
            }
            className="inline-flex items-center gap-1.5 rounded-full bg-white text-[#0f0b0a] px-4 py-2 text-xs font-bold shadow"
          >
            <Send className="w-3.5 h-3.5 text-[#b91c1c]" />
            Send All Pending Reminders
          </button>
          <button
            disabled={busy}
            onClick={() =>
              runAction(() => api.post('/api/whatsapp/retry-failed'), 'Retried failed UltraMsg logs.')
            }
            className="inline-flex items-center gap-1.5 rounded-full bg-[#b91c1c] text-white px-4 py-2 text-xs font-bold"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry Failed
          </button>
          {settings.pause_all_automated ? (
            <button
              disabled={busy}
              onClick={() =>
                runAction(() => api.post('/api/whatsapp/resume-all'), 'Automated reminders resumed.')
              }
              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 text-white px-4 py-2 text-xs font-bold"
            >
              <PlayCircle className="w-3.5 h-3.5" /> Resume All
            </button>
          ) : (
            <button
              disabled={busy}
              onClick={() =>
                runAction(() => api.post('/api/whatsapp/pause-all'), 'All automated reminders paused.')
              }
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0f0b0a] border border-white/15 text-stone-200 px-4 py-2 text-xs font-bold"
            >
              <PauseCircle className="w-3.5 h-3.5" /> Pause All
            </button>
          )}
        </div>
      </div>

      {configured && instanceStatus && instanceStatus.account_status !== 'authenticated' && (
        <div className="rounded-xl bg-amber-500/15 border border-amber-400/40 p-4 text-xs text-amber-100 flex items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
            <div>
              <p className="font-bold">
                UltraMsg Session Status: <span className="uppercase">{instanceStatus.account_status}</span>
              </p>
              <p className="text-amber-200/80 mt-0.5">
                {instanceStatus.account_status === 'qr' || instanceStatus.account_status === 'standby'
                  ? 'Open your UltraMsg dashboard (ultramsg.com) and link/scan your WhatsApp device so live messages can be delivered.'
                  : instanceStatus.detail || 'Verify your UltraMsg instance connection.'}
              </p>
            </div>
          </div>
          <button
            onClick={loadDashboard}
            className="rounded-full bg-white text-[#0f0b0a] px-3.5 py-1.5 text-[11px] font-bold shrink-0"
          >
            Refresh Status
          </button>
        </div>
      )}

      {!configured && (
        <div className="rounded-xl bg-amber-500/15 border border-amber-400/40 p-4 text-xs text-amber-100 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
          <div>
            <p className="font-bold">UltraMsg Credentials Not Configured</p>
            <p className="text-amber-200/80 mt-0.5">
              Set <code className="bg-black/40 px-1 rounded">ULTRAMSG_INSTANCE_ID</code> and{' '}
              <code className="bg-black/40 px-1 rounded">ULTRAMSG_TOKEN</code> in{' '}
              <code className="bg-black/40 px-1 rounded">.env</code> to send live WhatsApp messages.
              Send attempts are logged honestly as Failed so you can retry once configured.
            </p>
          </div>
        </div>
      )}

      {notice && (
        <div className="rounded-xl bg-white/10 border border-amber-400/30 px-4 py-2.5 text-xs text-white flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-amber-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Metrics Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
        <StatBox label="Total Messages" value={stats.total_messages} />
        <StatBox label="Submitted" value={stats.submitted_messages} accent="text-amber-300" />
        <StatBox label="Delivered" value={stats.delivered_messages} accent="text-emerald-400" />
        <StatBox label="Failed" value={stats.failed_messages} accent="text-red-400" />
        <StatBox label="Pending Reminders" value={stats.pending_reminders} />
        <StatBox label="Outstanding Accts" value={stats.customers_with_outstanding} />
        <StatBox
          label="Last Message"
          value={stats.last_message_date ? formatDatePK(stats.last_message_date) : 'Never'}
        />
      </div>

      {/* Automation Settings */}
      <div className="luxury-card p-5 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-6">
          <label className="flex items-center gap-2 cursor-pointer text-stone-200">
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
          <label className="flex items-center gap-2 cursor-pointer text-stone-200">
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
        <span className="text-stone-400">Rate Limit: {settings.rate_limit_seconds}s / message</span>
      </div>

      {/* Customers with Outstanding + Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="luxury-card p-5">
          <h2 className="font-display-heading text-sm text-white mb-3">
            OUTSTANDING REMINDER QUEUE
          </h2>
          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {outstanding.map((c) => (
              <div
                key={c.id}
                className="rounded-xl bg-white/[0.03] border border-white/5 p-3 text-xs flex items-center justify-between gap-2"
              >
                <div>
                  <p className="font-bold text-white">{c.full_name}</p>
                  <p className="text-stone-400">{c.whatsapp_number}</p>
                  <p className="text-amber-300 font-semibold mt-0.5">
                    {formatPKR(c.current_balance)}
                  </p>
                </div>
                <button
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
                  className="rounded-full bg-white text-[#0f0b0a] disabled:bg-white/10 disabled:text-stone-500 px-3 py-1.5 text-[11px] font-bold"
                  title={!c.whatsapp_consent ? 'Customer has not opted in' : 'Send Reminder'}
                >
                  {c.whatsapp_consent ? 'Send Reminder' : 'No Consent'}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="luxury-card p-5 lg:col-span-2 overflow-x-auto">
          <div className="flex items-center gap-2 mb-3">
            <MessageSquare className="w-4 h-4 text-amber-400" />
            <h2 className="font-display-heading text-sm text-white">ULTRAMSG MESSAGE LOGS</h2>
          </div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 text-stone-400 uppercase">
                <th className="py-2 pr-3">Customer</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Phone</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Provider ID</th>
                <th className="py-2 pr-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="py-2.5 pr-3 font-semibold text-white">{l.customer_name}</td>
                  <td className="py-2.5 pr-3 text-stone-300">{l.message_type}</td>
                  <td className="py-2.5 pr-3 text-stone-400">{l.recipient_phone}</td>
                  <td className="py-2.5 pr-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        l.status === 'delivered' || l.status === 'read'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : l.status === 'submitted'
                          ? 'bg-amber-500/20 text-amber-300'
                          : l.status === 'failed'
                          ? 'bg-[#dc2626]/25 text-red-300'
                          : 'bg-stone-700 text-stone-200'
                      }`}
                    >
                      {l.status}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-stone-400">{l.provider_message_id || '—'}</td>
                  <td className="py-2.5 pr-3 text-stone-400 max-w-[220px] truncate">
                    {l.error_message || l.message_body}
                  </td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-stone-500">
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

function StatBox({ label, value, accent = 'text-white' }) {
  return (
    <div className="luxury-card p-3.5">
      <span className="text-[10px] uppercase tracking-wider text-stone-400 block">{label}</span>
      <span className={`text-lg font-bold mt-1 block ${accent}`}>{value}</span>
    </div>
  )
}
