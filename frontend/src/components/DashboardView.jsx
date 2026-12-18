import React from 'react'
import {
  Users,
  Wallet,
  ArrowUpRight,
  ArrowDownLeft,
  AlertTriangle,
  MessageSquare,
  Sparkles,
  CalendarDays,
} from 'lucide-react'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts'
import { formatPKR } from '../utils/format'

export default function DashboardView({
  summary,
  onNavigate,
  onSelectCustomer,
  onOpenNewEntry,
  aiInsightPreview,
}) {
  if (!summary) {
    return (
      <div className="luxury-card p-8 text-center text-stone-400">
        Loading store financial summary...
      </div>
    )
  }

  const wa = summary.whatsapp_summary || {}

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <section className="crimson-hero-card p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="rounded-full bg-[#0f0b0a]/70 border border-amber-400/30 px-3 py-0.5 text-[11px] font-semibold text-amber-300">
              PKR SMART LEDGER
            </span>
            {summary.has_demo_data && (
              <span className="rounded-full bg-white/15 px-3 py-0.5 text-[11px] font-semibold text-white">
                Includes Labelled Demo Customers
              </span>
            )}
          </div>
          <h1 className="font-display-heading text-2xl sm:text-3xl text-white">
            AL JANNAT STORE CREDIT COMMAND
          </h1>
          <p className="text-red-100/90 text-sm mt-1.5 max-w-2xl">
            Deterministic Udhaar &amp; payment tracking with AI voice/receipt entry, UltraMsg WhatsApp alerts, and credit risk intelligence.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => onOpenNewEntry('credit')}
            className="rounded-full bg-white text-[#0f0b0a] hover:bg-amber-50 px-5 py-2.5 text-sm font-bold shadow-lg transition"
          >
            + Add Udhaar
          </button>
          <button
            onClick={() => onOpenNewEntry('payment')}
            className="rounded-full bg-[#0f0b0a] text-white border border-amber-400/40 hover:bg-black px-5 py-2.5 text-sm font-bold transition"
          >
            Record Payment
          </button>
        </div>
      </section>

      {/* Primary KPI Grid */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Total Outstanding Credit"
          value={formatPKR(summary.total_outstanding_credit)}
          subtitle={`${summary.total_customers} active customers`}
          icon={Wallet}
          accent="text-amber-400"
        />
        <KpiCard
          title="Today's Credit Given"
          value={formatPKR(summary.today_credit)}
          subtitle={`Month: ${formatPKR(summary.monthly_credit)}`}
          icon={ArrowUpRight}
          accent="text-red-400"
        />
        <KpiCard
          title="Today's Payments"
          value={formatPKR(summary.today_payments)}
          subtitle={`Month: ${formatPKR(summary.monthly_payments)}`}
          icon={ArrowDownLeft}
          accent="text-emerald-400"
        />
        <KpiCard
          title="Customers Near Limit"
          value={String(summary.customers_near_limit_count)}
          subtitle={`${summary.customers_over_limit_count} over credit limit`}
          icon={AlertTriangle}
          badge={summary.customers_near_limit_count > 0 ? 'Attention' : null}
          accent="text-amber-300"
        />
      </section>

      {/* Chart + Top Outstanding Customers */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="luxury-card p-6 lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display-heading text-base text-white">
                CREDIT VS PAYMENTS (LAST 7 DAYS)
              </h2>
              <p className="text-xs text-stone-400">Confirmed PKR transactions (Asia/Karachi)</p>
            </div>
            <CalendarDays className="w-5 h-5 text-amber-400" />
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.daily_chart || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                <XAxis dataKey="date" stroke="#a8a29e" fontSize={12} />
                <YAxis stroke="#a8a29e" fontSize={12} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#160c09',
                    borderColor: 'rgba(212,175,55,0.35)',
                    borderRadius: '12px',
                    color: '#fff',
                  }}
                  formatter={(val) => formatPKR(val)}
                />
                <Bar dataKey="credit" name="Credit (Udhaar)" fill="#b91c1c" radius={[6, 6, 0, 0]} />
                <Bar dataKey="payments" name="Payments" fill="#d4af37" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Top Outstanding Customers */}
        <div className="luxury-card p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display-heading text-base text-white">TOP OUTSTANDING</h2>
              <button
                onClick={() => onNavigate('customers')}
                className="text-xs text-amber-400 hover:underline font-semibold"
              >
                View All
              </button>
            </div>
            <div className="space-y-3">
              {(summary.top_outstanding_customers || []).map((c) => (
                <button
                  key={c.id}
                  onClick={() => onSelectCustomer(c)}
                  className="w-full text-left rounded-xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/5 p-3 transition flex items-center justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white">{c.full_name}</span>
                      {c.is_demo && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                          DEMO
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-stone-400">
                      Limit: {formatPKR(c.credit_limit)} ({c.utilization_pct}%)
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-amber-300">
                      {formatPKR(c.current_balance)}
                    </p>
                    {c.over_limit && (
                      <span className="inline-block text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#dc2626] text-white">
                        OVER LIMIT
                      </span>
                    )}
                  </div>
                </button>
              ))}
              {(!summary.top_outstanding_customers || summary.top_outstanding_customers.length === 0) && (
                <p className="text-xs text-stone-400 py-6 text-center">No outstanding balances.</p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Bottom Row: Recent Transactions + AI & WhatsApp Summaries */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="luxury-card p-6 lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display-heading text-base text-white">RECENT TRANSACTIONS</h2>
            <button
              onClick={() => onNavigate('transactions')}
              className="text-xs text-amber-400 hover:underline font-semibold"
            >
              Full Ledger
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-stone-400 uppercase">
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3">Source</th>
                  <th className="py-2 pr-3">Description</th>
                  <th className="py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {(summary.recent_transactions || []).slice(0, 7).map((tx) => (
                  <tr key={tx.id} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 pr-3 font-medium text-white">{tx.customer_name}</td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          tx.tx_type === 'credit'
                            ? 'bg-[#dc2626]/25 text-red-300'
                            : tx.tx_type === 'payment'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {tx.tx_type}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-stone-400 capitalize">{tx.entry_source}</td>
                    <td className="py-2.5 pr-3 text-stone-300 max-w-[200px] truncate">
                      {tx.description}
                    </td>
                    <td className="py-2.5 text-right font-semibold text-white">
                      {formatPKR(tx.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* AI + WhatsApp Summary */}
        <div className="space-y-4">
          <div className="luxury-card p-5">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400" />
                <h3 className="font-display-heading text-sm text-white">AI BUSINESS INSIGHTS</h3>
              </div>
              <button
                onClick={() => onNavigate('ai')}
                className="text-xs text-amber-400 hover:underline font-semibold"
              >
                Open AI
              </button>
            </div>
            <p className="text-xs text-stone-300 leading-relaxed">
              {aiInsightPreview ||
                `Monthly credit stands at ${formatPKR(summary.monthly_credit)} with ${formatPKR(
                  summary.monthly_payments,
                )} collected. ${summary.customers_near_limit_count} customer(s) are near or above credit limits.`}
            </p>
          </div>

          <div className="luxury-card p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-amber-400" />
                <h3 className="font-display-heading text-sm text-white">WHATSAPP (ULTRAMSG)</h3>
              </div>
              <button
                onClick={() => onNavigate('whatsapp')}
                className="text-xs text-amber-400 hover:underline font-semibold"
              >
                Manage
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-white/[0.03] p-2.5">
                <span className="text-stone-400 block">Submitted</span>
                <span className="text-base font-bold text-white">{wa.submitted_messages || 0}</span>
              </div>
              <div className="rounded-lg bg-white/[0.03] p-2.5">
                <span className="text-stone-400 block">Delivered</span>
                <span className="text-base font-bold text-emerald-400">
                  {wa.delivered_messages || 0}
                </span>
              </div>
              <div className="rounded-lg bg-white/[0.03] p-2.5">
                <span className="text-stone-400 block">Failed</span>
                <span className="text-base font-bold text-red-400">{wa.failed_messages || 0}</span>
              </div>
              <div className="rounded-lg bg-white/[0.03] p-2.5">
                <span className="text-stone-400 block">Status</span>
                <span className="text-xs font-bold text-amber-300">
                  {wa.pause_all_automated ? 'Paused' : wa.ultramsg_configured ? 'Ready' : 'Not Configured'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

function KpiCard({ title, value, subtitle, icon: Icon, badge, accent }) {
  return (
    <div className="luxury-card p-5 flex flex-col justify-between">
      <div className="flex items-start justify-between">
        <span className="text-xs uppercase tracking-wider text-stone-400 font-semibold">{title}</span>
        <div className="p-2 rounded-xl bg-white/[0.04] border border-white/5">
          <Icon className={`w-4 h-4 ${accent}`} />
        </div>
      </div>
      <div className="mt-3">
        <div className="flex items-center gap-2">
          <p className="text-2xl font-bold text-white">{value}</p>
          {badge && (
            <span className="rounded-full bg-[#dc2626] px-2 py-0.5 text-[10px] font-bold text-white">
              {badge}
            </span>
          )}
        </div>
        <p className="text-xs text-stone-400 mt-1">{subtitle}</p>
      </div>
    </div>
  )
}
