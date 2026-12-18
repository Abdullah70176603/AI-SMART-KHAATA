import React, { useEffect, useState, useCallback } from 'react'
import {
  BrainCircuit,
  ShieldAlert,
  TrendingUp,
  Info,
  Users,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react'
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'
import { useTheme } from '../context/ThemeContext'

export default function MLAnalyticsView() {
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const [data, setData] = useState(null)
  const [allowDemo, setAllowDemo] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadML = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await api.get(`/api/ml/analytics?allow_demo_models=${allowDemo}`)
      setData(res.data)
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLoading(false)
    }
  }, [allowDemo])

  useEffect(() => {
    loadML()
  }, [loadML])

  if (loading && !data) {
    return (
      <div className="saas-card p-8 text-center text-[var(--text-secondary)] text-xs">
        Running Scikit-learn models...
      </div>
    )
  }

  if (error) {
    return (
      <div
        role="alert"
        className="saas-card p-6 text-xs"
        style={{ color: 'var(--danger-text)' }}
      >
        {error}
      </div>
    )
  }

  if (!data) return null

  const {
    data_readiness: readiness,
    customer_assessments,
    segmentation,
    anomaly_detection,
    cash_flow_forecast,
  } = data

  const gridStroke = isDark ? '#334155' : '#E2E8F0'
  const axisStroke = isDark ? '#CBD5E1' : '#64748B'

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-[var(--text-main)]">
            Machine Learning Analytics (Advisory)
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Scikit-learn Random Forest, K-Means, Isolation Forest &amp; Ridge Regression with strict data-sufficiency honesty.
          </p>
        </div>

        <label className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-card)] border border-[var(--border-color)] px-4 py-2 text-xs font-semibold text-[var(--text-main)] cursor-pointer shadow-xs">
          <input
            type="checkbox"
            checked={allowDemo}
            onChange={(e) => setAllowDemo(e.target.checked)}
          />
          <span>Run Demo Dataset Mode (Labelled)</span>
        </label>
      </div>

      {/* Data Readiness Banner */}
      <div className="saas-panel p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex items-center gap-2.5 text-[var(--text-main)]">
          <Info className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
          <span className="font-medium">{readiness.disclaimer}</span>
        </div>
        <div className="flex flex-wrap gap-3 text-[11px] text-[var(--text-secondary)]">
          <span>
            Real Customers: <strong className="text-[var(--text-main)]">{readiness.real_customers}</strong>
          </span>
          <span>
            Real Txs:{' '}
            <strong className="text-[var(--text-main)]">{readiness.real_confirmed_transactions}</strong>
          </span>
          <span>
            Total Incl. Demo:{' '}
            <strong className="text-[var(--accent-primary)]">
              {readiness.total_customers_including_demo}
            </strong>
          </span>
        </div>
      </div>

      {/* Customer Payment Behaviour, Risk Scoring & Advisory Credit Limits */}
      <div className="saas-card p-6 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <BrainCircuit className="w-5 h-5 text-[var(--accent-primary)]" />
            <h2 className="text-base font-bold text-[var(--text-main)]">
              Credit-Risk Scoring &amp; Limit Recommendations
            </h2>
          </div>
          <span className="text-[11px] text-[var(--accent-primary)] font-semibold">
            {data.risk_model_note}
          </span>
        </div>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-color)] text-[var(--text-secondary)] uppercase">
              <th className="py-2 pr-3">Customer</th>
              <th className="py-2 pr-3">Behaviour</th>
              <th className="py-2 pr-3">Repayment %</th>
              <th className="py-2 pr-3">Risk Score</th>
              <th className="py-2 pr-3">Current Limit</th>
              <th className="py-2 pr-3">Advisory Limit</th>
              <th className="py-2 pr-3">Model Basis</th>
              <th className="py-2">Advisory Note</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-color)]">
            {customer_assessments.map((row) => {
              const isHigh = row.risk_level === 'High Risk'
              const isMed = row.risk_level === 'Medium Risk'
              return (
                <tr key={row.customer_id} className="hover:bg-[var(--bg-hover)]/50">
                  <td className="py-2.5 pr-3 font-semibold text-[var(--text-main)]">
                    {row.full_name}{' '}
                    {row.is_demo && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] text-[var(--text-main)]">
                        DEMO
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 text-[var(--text-secondary)]">
                    {row.payment_behaviour}
                  </td>
                  <td className="py-2.5 pr-3 text-[var(--text-main)] font-semibold">
                    {row.repayment_ratio_pct}%
                  </td>
                  <td className="py-2.5 pr-3">
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border whitespace-nowrap"
                      style={{
                        backgroundColor: isHigh
                          ? 'var(--danger-bg)'
                          : isMed
                          ? 'var(--warn-bg)'
                          : 'var(--success-bg)',
                        borderColor: isHigh
                          ? 'var(--danger-border)'
                          : isMed
                          ? 'var(--warn-border)'
                          : 'var(--success-border)',
                        color: isHigh
                          ? 'var(--danger-text)'
                          : isMed
                          ? 'var(--warn-text)'
                          : 'var(--success-text)',
                      }}
                    >
                      {isHigh ? (
                        <ShieldAlert className="w-3 h-3" />
                      ) : isMed ? (
                        <AlertTriangle className="w-3 h-3" />
                      ) : (
                        <CheckCircle2 className="w-3 h-3" />
                      )}
                      {row.risk_level} ({row.model_confidence_pct}%)
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-[var(--text-secondary)]">
                    {formatPKR(row.credit_limit)}
                  </td>
                  <td className="py-2.5 pr-3 font-bold text-[var(--accent-primary)]">
                    {formatPKR(row.recommended_credit_limit)}
                  </td>
                  <td className="py-2.5 pr-3 text-[11px] text-[var(--text-secondary)]">
                    {row.data_basis}
                  </td>
                  <td className="py-2.5 text-[var(--text-secondary)] max-w-[220px]">
                    {row.advisory_rationale}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Segmentation + Anomaly + Forecast */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Segmentation */}
        <div className="saas-card saas-card-hover animate-card-enter animate-delay-1 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-sm font-bold text-[var(--text-main)]">Segmentation</h3>
            </div>
            <StatusBadge status={segmentation.status} />
          </div>
          <p className="text-[11px] text-[var(--text-secondary)]">{segmentation.algorithm}</p>
          {segmentation.status === 'Insufficient Data' ? (
            <div
              className="rounded-xl border p-3 text-xs"
              style={{
                backgroundColor: 'var(--warn-bg)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-text)',
              }}
            >
              {segmentation.message}
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {segmentation.segments.map((s) => (
                <div
                  key={s.customer_id}
                  className="flex justify-between rounded-xl bg-[var(--bg-main)] border border-[var(--border-color)] p-2.5"
                >
                  <span className="text-[var(--text-main)] font-semibold">{s.full_name}</span>
                  <span className="text-[var(--accent-primary)] font-bold">{s.segment}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Anomaly Detection */}
        <div className="saas-card saas-card-hover animate-card-enter animate-delay-2 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-sm font-bold text-[var(--text-main)]">Anomaly Detection</h3>
            </div>
            <StatusBadge status={anomaly_detection.status} />
          </div>
          <p className="text-[11px] text-[var(--text-secondary)]">{anomaly_detection.algorithm}</p>
          {anomaly_detection.status === 'Insufficient Data' ? (
            <div
              className="rounded-xl border p-3 text-xs"
              style={{
                backgroundColor: 'var(--warn-bg)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-text)',
              }}
            >
              {anomaly_detection.message}
            </div>
          ) : (
            <div className="space-y-2 text-xs max-h-56 overflow-y-auto">
              {anomaly_detection.anomalies.map((a) => (
                <div
                  key={a.tx_id}
                  className="rounded-xl border p-2.5"
                  style={{
                    backgroundColor: 'var(--danger-bg)',
                    borderColor: 'var(--danger-border)',
                    color: 'var(--danger-text)',
                  }}
                >
                  <div className="flex justify-between font-bold">
                    <span>{a.customer_name}</span>
                    <span>{formatPKR(a.amount)}</span>
                  </div>
                  <span className="text-[11px] opacity-90">
                    TX #{a.tx_id} ({a.tx_type}) • {a.tx_date}
                  </span>
                </div>
              ))}
              {anomaly_detection.anomalies.length === 0 && (
                <p className="text-[var(--text-secondary)]">No statistical outliers detected.</p>
              )}
            </div>
          )}
        </div>

        {/* Cash-Flow Forecasting */}
        <div className="saas-card saas-card-hover animate-card-enter animate-delay-3 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-sm font-bold text-[var(--text-main)]">7-Day Forecast</h3>
            </div>
            <StatusBadge status={cash_flow_forecast.status} />
          </div>
          <p className="text-[11px] text-[var(--text-secondary)]">
            {cash_flow_forecast.algorithm}
          </p>
          {cash_flow_forecast.status === 'Insufficient Data' ? (
            <div
              className="rounded-xl border p-3 text-xs"
              style={{
                backgroundColor: 'var(--warn-bg)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-text)',
              }}
            >
              {cash_flow_forecast.message}
            </div>
          ) : (
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={cash_flow_forecast.points}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis dataKey="date" stroke={axisStroke} fontSize={10} />
                  <YAxis stroke={axisStroke} fontSize={10} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? '#1E293B' : '#FFFFFF',
                      borderColor: isDark ? '#475569' : '#E2E8F0',
                      borderRadius: '10px',
                      color: isDark ? '#F8FAFC' : '#172B4D',
                    }}
                    formatter={(val) => formatPKR(val)}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Line
                    type="monotone"
                    dataKey="projected_payments"
                    stroke={isDark ? '#38BDF8' : '#2563EB'}
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                    name="Payments (Solid)"
                  />
                  <Line
                    type="monotone"
                    dataKey="projected_credit"
                    stroke={isDark ? '#FB923C' : '#EA580C'}
                    strokeWidth={2.5}
                    strokeDasharray="6 3"
                    dot={{ r: 3 }}
                    name="Credit (Dashed)"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function StatusBadge({ status }) {
  const isInsufficient = status === 'Insufficient Data'
  return (
    <span
      className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase border"
      style={{
        backgroundColor: isInsufficient ? 'var(--warn-bg)' : 'var(--success-bg)',
        borderColor: isInsufficient ? 'var(--warn-border)' : 'var(--success-border)',
        color: isInsufficient ? 'var(--warn-text)' : 'var(--success-text)',
      }}
    >
      {isInsufficient ? (
        <AlertTriangle className="w-3 h-3" />
      ) : (
        <CheckCircle2 className="w-3 h-3" />
      )}
      {status}
    </span>
  )
}
