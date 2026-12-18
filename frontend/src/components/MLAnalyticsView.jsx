import React, { useEffect, useState, useCallback } from 'react'
import { BrainCircuit, ShieldAlert, TrendingUp, Info, Users } from 'lucide-react'
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'

export default function MLAnalyticsView() {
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
    return <div className="luxury-card p-8 text-center text-stone-400 text-xs">Running Scikit-learn models...</div>
  }

  if (error) {
    return <div className="luxury-card p-6 text-xs text-red-200">{error}</div>
  }

  if (!data) return null

  const { data_readiness: readiness, customer_assessments, segmentation, anomaly_detection, cash_flow_forecast } = data

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display-heading text-2xl text-white">
            MACHINE LEARNING ANALYTICS (ADVISORY)
          </h1>
          <p className="text-xs text-stone-400">
            Scikit-learn Random Forest, K-Means, Isolation Forest &amp; Ridge Regression with strict data-sufficiency honesty.
          </p>
        </div>

        <label className="inline-flex items-center gap-2 rounded-full bg-[#0f0b0a] border border-amber-400/30 px-4 py-2 text-xs text-amber-200 cursor-pointer">
          <input
            type="checkbox"
            checked={allowDemo}
            onChange={(e) => setAllowDemo(e.target.checked)}
          />
          <span>Run Demo Dataset Mode (Labelled)</span>
        </label>
      </div>

      {/* Data Readiness Banner */}
      <div className="luxury-card p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex items-center gap-2.5 text-stone-200">
          <Info className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{readiness.disclaimer}</span>
        </div>
        <div className="flex flex-wrap gap-3 text-[11px] text-stone-300">
          <span>Real Customers: <strong className="text-white">{readiness.real_customers}</strong></span>
          <span>Real Txs: <strong className="text-white">{readiness.real_confirmed_transactions}</strong></span>
          <span>Total Incl. Demo: <strong className="text-amber-300">{readiness.total_customers_including_demo}</strong></span>
        </div>
      </div>

      {/* Customer Payment Behaviour, Risk Scoring & Advisory Credit Limits */}
      <div className="luxury-card p-6 overflow-x-auto">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <BrainCircuit className="w-5 h-5 text-amber-400" />
            <h2 className="font-display-heading text-base text-white">
              CREDIT-RISK SCORING &amp; LIMIT RECOMMENDATIONS
            </h2>
          </div>
          <span className="text-[11px] text-amber-300">{data.risk_model_note}</span>
        </div>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-white/10 text-stone-400 uppercase">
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
          <tbody className="divide-y divide-white/5">
            {customer_assessments.map((row) => (
              <tr key={row.customer_id}>
                <td className="py-2.5 pr-3 font-semibold text-white">
                  {row.full_name}{' '}
                  {row.is_demo && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                      DEMO
                    </span>
                  )}
                </td>
                <td className="py-2.5 pr-3 text-stone-300">{row.payment_behaviour}</td>
                <td className="py-2.5 pr-3 text-stone-300">{row.repayment_ratio_pct}%</td>
                <td className="py-2.5 pr-3">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      row.risk_level === 'High Risk'
                        ? 'bg-[#dc2626] text-white'
                        : row.risk_level === 'Medium Risk'
                        ? 'bg-amber-500/25 text-amber-200'
                        : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {row.risk_level} ({row.model_confidence_pct}%)
                  </span>
                </td>
                <td className="py-2.5 pr-3 text-stone-300">{formatPKR(row.credit_limit)}</td>
                <td className="py-2.5 pr-3 font-bold text-amber-300">
                  {formatPKR(row.recommended_credit_limit)}
                </td>
                <td className="py-2.5 pr-3 text-[11px] text-stone-400">{row.data_basis}</td>
                <td className="py-2.5 text-stone-300 max-w-[220px]">{row.advisory_rationale}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Segmentation + Anomaly + Forecast */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Segmentation */}
        <div className="luxury-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-amber-400" />
              <h3 className="font-display-heading text-sm text-white">SEGMENTATION</h3>
            </div>
            <StatusBadge status={segmentation.status} />
          </div>
          <p className="text-[11px] text-stone-400">{segmentation.algorithm}</p>
          {segmentation.status === 'Insufficient Data' ? (
            <div className="rounded-xl bg-amber-500/10 border border-amber-400/25 p-3 text-xs text-amber-100">
              {segmentation.message}
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {segmentation.segments.map((s) => (
                <div key={s.customer_id} className="flex justify-between rounded-lg bg-white/[0.03] p-2.5">
                  <span className="text-white font-medium">{s.full_name}</span>
                  <span className="text-amber-300 font-semibold">{s.segment}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Anomaly Detection */}
        <div className="luxury-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              <h3 className="font-display-heading text-sm text-white">ANOMALY DETECTION</h3>
            </div>
            <StatusBadge status={anomaly_detection.status} />
          </div>
          <p className="text-[11px] text-stone-400">{anomaly_detection.algorithm}</p>
          {anomaly_detection.status === 'Insufficient Data' ? (
            <div className="rounded-xl bg-amber-500/10 border border-amber-400/25 p-3 text-xs text-amber-100">
              {anomaly_detection.message}
            </div>
          ) : (
            <div className="space-y-2 text-xs max-h-56 overflow-y-auto">
              {anomaly_detection.anomalies.map((a) => (
                <div key={a.tx_id} className="rounded-lg bg-[#dc2626]/15 border border-[#dc2626]/40 p-2.5">
                  <div className="flex justify-between font-bold text-white">
                    <span>{a.customer_name}</span>
                    <span>{formatPKR(a.amount)}</span>
                  </div>
                  <span className="text-[11px] text-red-200">
                    TX #{a.tx_id} ({a.tx_type}) • {a.tx_date}
                  </span>
                </div>
              ))}
              {anomaly_detection.anomalies.length === 0 && (
                <p className="text-stone-400">No statistical outliers detected.</p>
              )}
            </div>
          )}
        </div>

        {/* Cash-Flow Forecasting */}
        <div className="luxury-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-amber-400" />
              <h3 className="font-display-heading text-sm text-white">7-DAY FORECAST</h3>
            </div>
            <StatusBadge status={cash_flow_forecast.status} />
          </div>
          <p className="text-[11px] text-stone-400">{cash_flow_forecast.algorithm}</p>
          {cash_flow_forecast.status === 'Insufficient Data' ? (
            <div className="rounded-xl bg-amber-500/10 border border-amber-400/25 p-3 text-xs text-amber-100">
              {cash_flow_forecast.message}
            </div>
          ) : (
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={cash_flow_forecast.points}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                  <XAxis dataKey="date" stroke="#a8a29e" fontSize={10} />
                  <YAxis stroke="#a8a29e" fontSize={10} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#160c09', borderRadius: '10px' }}
                    formatter={(val) => formatPKR(val)}
                  />
                  <Line type="monotone" dataKey="projected_payments" stroke="#d4af37" name="Payments" />
                  <Line type="monotone" dataKey="projected_credit" stroke="#b91c1c" name="Credit" />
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
      className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase ${
        isInsufficient
          ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
          : 'bg-emerald-500/20 text-emerald-300'
      }`}
    >
      {status}
    </span>
  )
}
