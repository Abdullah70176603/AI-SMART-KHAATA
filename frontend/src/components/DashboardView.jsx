import React from 'react'
import {
  Wallet,
  ArrowUpRight,
  ArrowDownLeft,
  AlertTriangle,
  MessageSquare,
  Sparkles,
  CalendarDays,
  ShieldAlert,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts'
import { formatPKR } from '../utils/format'
import { useTheme } from '../context/ThemeContext'

export default function DashboardView({
  summary,
  onNavigate,
  onSelectCustomer,
  onOpenNewEntry,
  aiInsightPreview,
}) {
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'

  if (!summary) {
    return (
      <div className="saas-card p-8 text-center text-sm text-[var(--text-secondary)]">
        Loading store financial summary...
      </div>
    )
  }

  const wa = summary.whatsapp_summary || {}
  const gridStroke = isDark ? '#334155' : '#E2E8F0'
  const axisStroke = isDark ? '#CBD5E1' : '#64748B'

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <section className="saas-hero p-6 sm:p-7 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="rounded-full bg-white/15 border border-white/25 px-3 py-0.5 text-[11px] font-semibold text-white">
              PKR SMART LEDGER
            </span>
            {summary.has_demo_data && (
              <span className="rounded-full bg-white/15 border border-white/25 px-3 py-0.5 text-[11px] font-semibold text-white">
                Includes Labelled Demo Records
              </span>
            )}
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">
            AL JANNAT STORE CREDIT OVERVIEW
          </h1>
          <p className="text-blue-100 text-xs sm:text-sm mt-1.5 max-w-2xl">
            Deterministic Udhaar &amp; payment tracking with AI voice/receipt entry, UltraMsg WhatsApp alerts, and credit risk intelligence.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onOpenNewEntry('credit')}
            className="rounded-full bg-white text-[#172B4D] hover:bg-[#EAF4FF] px-5 py-2.5 text-xs sm:text-sm font-bold shadow-sm transition inline-flex items-center gap-1.5"
          >
            <ArrowUpRight className="w-4 h-4 text-[#2563EB]" />
            <span>+ Add Udhaar</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenNewEntry('payment')}
            className="rounded-full bg-white/15 hover:bg-white/25 text-white border border-white/30 px-5 py-2.5 text-xs sm:text-sm font-bold transition inline-flex items-center gap-1.5"
          >
            <ArrowDownLeft className="w-4 h-4" />
            <span>Record Payment</span>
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
          tone="primary"
          delayClass="animate-delay-1"
        />
        <KpiCard
          title="Today's Credit Given"
          value={`+ ${formatPKR(summary.today_credit)}`}
          subtitle={`Month: ${formatPKR(summary.monthly_credit)}`}
          icon={ArrowUpRight}
          tone="credit"
          delayClass="animate-delay-2"
        />
        <KpiCard
          title="Today's Payments"
          value={`- ${formatPKR(summary.today_payments)}`}
          subtitle={`Month: ${formatPKR(summary.monthly_payments)}`}
          icon={ArrowDownLeft}
          tone="payment"
          delayClass="animate-delay-3"
        />
        <KpiCard
          title="Customers Near Limit"
          value={String(summary.customers_near_limit_count)}
          subtitle={`${summary.customers_over_limit_count} over credit limit`}
          icon={AlertTriangle}
          badge={summary.customers_near_limit_count > 0 ? 'Review Needed' : 'Healthy'}
          tone={summary.customers_near_limit_count > 0 ? 'warn' : 'payment'}
          delayClass="animate-delay-4"
        />
      </section>

      {/* Chart + Top Outstanding Customers */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="saas-card p-6 lg:col-span-2 min-w-0">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-bold text-[var(--text-main)]">
                Credit vs Payments (Last 7 Days)
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Hatched bars = Credit (+), Solid bars = Payments (-)
              </p>
            </div>
            <div className="p-2 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-color)]">
              <CalendarDays className="w-4 h-4 text-[var(--accent-primary)]" />
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.daily_chart || []}>
                <defs>
                  <pattern
                    id="creditHatch"
                    width="6"
                    height="6"
                    patternTransform="rotate(45 0 0)"
                    patternUnits="userSpaceOnUse"
                  >
                    <rect width="6" height="6" fill={isDark ? '#FB923C' : '#EA580C'} />
                    <line
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="6"
                      stroke={isDark ? '#0F172A' : '#FFFFFF'}
                      strokeWidth="2"
                      strokeOpacity="0.45"
                    />
                  </pattern>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                <XAxis dataKey="date" stroke={axisStroke} fontSize={12} />
                <YAxis stroke={axisStroke} fontSize={12} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: isDark ? '#1E293B' : '#FFFFFF',
                    borderColor: isDark ? '#475569' : '#E2E8F0',
                    borderRadius: '12px',
                    color: isDark ? '#F8FAFC' : '#172B4D',
                    boxShadow: '0 6px 20px rgba(15, 23, 42, 0.12)',
                  }}
                  formatter={(val) => formatPKR(val)}
                />
                <Legend wrapperStyle={{ fontSize: '12px', color: axisStroke }} />
                <Bar
                  dataKey="credit"
                  name="Credit Given (+)"
                  fill="url(#creditHatch)"
                  radius={[6, 6, 0, 0]}
                />
                <Bar
                  dataKey="payments"
                  name="Payments Received (-)"
                  fill={isDark ? '#38BDF8' : '#2563EB'}
                  radius={[6, 6, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Top Outstanding Customers */}
        <div className="saas-card p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[var(--text-main)]">Top Outstanding</h2>
              <button
                type="button"
                onClick={() => onNavigate('customers')}
                className="text-xs text-[var(--accent-primary)] hover:underline font-semibold"
              >
                View All
              </button>
            </div>
            <div className="space-y-2.5">
              {(summary.top_outstanding_customers || []).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onSelectCustomer(c)}
                  className="w-full text-left rounded-xl bg-[var(--bg-main)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] p-3 transition flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--text-main)]">
                        {c.full_name}
                      </span>
                      {c.is_demo && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] text-[var(--text-main)]">
                          DEMO
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Limit: {formatPKR(c.credit_limit)} ({c.utilization_pct}%)
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-[var(--text-main)]">
                      {formatPKR(c.current_balance)}
                    </p>
                    {c.over_limit && (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border mt-0.5"
                        style={{
                          backgroundColor: 'var(--danger-bg)',
                          borderColor: 'var(--danger-border)',
                          color: 'var(--danger-text)',
                        }}
                      >
                        <ShieldAlert className="w-3 h-3" /> OVER LIMIT
                      </span>
                    )}
                  </div>
                </button>
              ))}
              {(!summary.top_outstanding_customers || summary.top_outstanding_customers.length === 0) && (
                <p className="text-xs text-[var(--text-secondary)] py-6 text-center">
                  No outstanding balances.
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Bottom Row: Recent Transactions + AI & WhatsApp Summaries */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="saas-card p-6 lg:col-span-2 min-w-0">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-bold text-[var(--text-main)]">Recent Transactions</h2>
            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="text-xs text-[var(--accent-primary)] hover:underline font-semibold"
            >
              Full Ledger
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-color)] text-[var(--text-secondary)] uppercase">
                  <th className="py-2.5 pr-3">Customer</th>
                  <th className="py-2.5 pr-3">Type</th>
                  <th className="py-2.5 pr-3">Source</th>
                  <th className="py-2.5 pr-3">Description</th>
                  <th className="py-2.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-color)]">
                {(summary.recent_transactions || []).slice(0, 7).map((tx) => {
                  const isPayment = tx.tx_type === 'payment'
                  const isCredit = tx.tx_type === 'credit'
                  const sign = isPayment ? '- ' : isCredit ? '+ ' : ''
                  return (
                    <tr key={tx.id} className="hover:bg-[var(--bg-hover)]/60">
                      <td className="py-2.5 pr-3 font-semibold text-[var(--text-main)]">
                        {tx.customer_name}
                      </td>
                      <td className="py-2.5 pr-3">
                        <TxTypeBadge type={tx.tx_type} />
                      </td>
                      <td className="py-2.5 pr-3 text-[var(--text-secondary)] capitalize">
                        {tx.entry_source}
                      </td>
                      <td className="py-2.5 pr-3 text-[var(--text-secondary)] max-w-[200px] truncate">
                        {tx.description}
                      </td>
                      <td
                        className="py-2.5 text-right font-bold whitespace-nowrap"
                        style={{
                          color: isPayment
                            ? 'var(--payment-text)'
                            : isCredit
                            ? 'var(--credit-text)'
                            : 'var(--text-main)',
                        }}
                      >
                        {sign}
                        {formatPKR(tx.amount)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* AI + WhatsApp Summary */}
        <div className="space-y-4">
          <div className="saas-card p-5">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
                <h3 className="text-sm font-bold text-[var(--text-main)]">AI Business Insights</h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('ai')}
                className="text-xs text-[var(--accent-primary)] hover:underline font-semibold"
              >
                Open AI
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {aiInsightPreview ||
                `Monthly credit stands at ${formatPKR(summary.monthly_credit)} with ${formatPKR(
                  summary.monthly_payments,
                )} collected. ${summary.customers_near_limit_count} customer(s) are near or above credit limits.`}
            </p>
          </div>

          <div className="saas-card p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[var(--accent-primary)]" />
                <h3 className="text-sm font-bold text-[var(--text-main)]">WhatsApp (UltraMsg)</h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('whatsapp')}
                className="text-xs text-[var(--accent-primary)] hover:underline font-semibold"
              >
                Manage
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="saas-panel p-2.5">
                <span className="text-[var(--text-secondary)] block">Submitted</span>
                <span className="text-base font-bold text-[var(--text-main)]">
                  {wa.submitted_messages || 0}
                </span>
              </div>
              <div className="saas-panel p-2.5">
                <span className="text-[var(--text-secondary)] block">Delivered</span>
                <span className="text-base font-bold" style={{ color: 'var(--success-text)' }}>
                  {wa.delivered_messages || 0}
                </span>
              </div>
              <div className="saas-panel p-2.5">
                <span className="text-[var(--text-secondary)] block">Failed</span>
                <span className="text-base font-bold" style={{ color: 'var(--danger-text)' }}>
                  {wa.failed_messages || 0}
                </span>
              </div>
              <div className="saas-panel p-2.5">
                <span className="text-[var(--text-secondary)] block">Status</span>
                <span className="text-xs font-bold text-[var(--accent-primary)]">
                  {wa.pause_all_automated
                    ? 'Paused'
                    : wa.ultramsg_configured
                    ? 'Ready'
                    : 'Not Configured'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

export function TxTypeBadge({ type }) {
  const styles =
    type === 'credit'
      ? {
          bg: 'var(--credit-bg)',
          border: 'var(--credit-border)',
          color: 'var(--credit-text)',
          Icon: ArrowUpRight,
          label: 'Credit (+)',
        }
      : type === 'payment'
      ? {
          bg: 'var(--payment-bg)',
          border: 'var(--payment-border)',
          color: 'var(--payment-text)',
          Icon: ArrowDownLeft,
          label: 'Payment (-)',
        }
      : type === 'reversal'
      ? {
          bg: 'var(--danger-bg)',
          border: 'var(--danger-border)',
          color: 'var(--danger-text)',
          Icon: RotateCcw,
          label: 'Reversal',
        }
      : {
          bg: 'var(--warn-bg)',
          border: 'var(--warn-border)',
          color: 'var(--warn-text)',
          Icon: AlertTriangle,
          label: 'Adjustment',
        }

  const Icon = styles.Icon
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border whitespace-nowrap"
      style={{
        backgroundColor: styles.bg,
        borderColor: styles.border,
        color: styles.color,
      }}
    >
      <Icon className="w-3 h-3" />
      <span>{styles.label}</span>
    </span>
  )
}

function KpiCard({ title, value, subtitle, icon: Icon, badge, tone = 'primary', delayClass = '' }) {
  const iconStyle =
    tone === 'credit'
      ? { bg: 'var(--credit-bg)', color: 'var(--credit-text)' }
      : tone === 'payment'
      ? { bg: 'var(--payment-bg)', color: 'var(--payment-text)' }
      : tone === 'warn'
      ? { bg: 'var(--warn-bg)', color: 'var(--warn-text)' }
      : { bg: 'var(--bg-panel)', color: 'var(--accent-primary)' }

  return (
    <div className={`saas-card saas-card-hover animate-card-enter ${delayClass} p-5 flex flex-col justify-between`}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs uppercase tracking-wider text-[var(--text-secondary)] font-semibold">
          {title}
        </span>
        <div
          className="p-2 rounded-xl border border-[var(--border-color)]"
          style={{ backgroundColor: iconStyle.bg, color: iconStyle.color }}
        >
          <Icon className="w-4 h-4" />
        </div>
      </div>
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xl sm:text-2xl font-extrabold text-[var(--text-main)]">{value}</p>
          {badge && (
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold border"
              style={{
                backgroundColor:
                  tone === 'warn' ? 'var(--warn-bg)' : 'var(--success-bg)',
                borderColor:
                  tone === 'warn' ? 'var(--warn-border)' : 'var(--success-border)',
                color: tone === 'warn' ? 'var(--warn-text)' : 'var(--success-text)',
              }}
            >
              {tone === 'warn' ? (
                <AlertTriangle className="w-3 h-3" />
              ) : (
                <CheckCircle2 className="w-3 h-3" />
              )}
              {badge}
            </span>
          )}
        </div>
        <p className="text-xs text-[var(--text-secondary)] mt-1">{subtitle}</p>
      </div>
    </div>
  )
}
