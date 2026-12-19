import React, { useState } from 'react'
import { RotateCcw, Check, XCircle, Plus, CheckCircle2, Clock, Trash2 } from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'
import { TxTypeBadge } from './DashboardView'

export default function TransactionsView({
  transactions,
  customers,
  onRefresh,
  onOpenNewEntry,
}) {
  const [filterType, setFilterType] = useState('')
  const [filterCustomer, setFilterCustomer] = useState('')
  const [reversingTx, setReversingTx] = useState(null)
  const [reason, setReason] = useState('')
  const [errMsg, setErrMsg] = useState('')

  const filtered = transactions.filter((t) => {
    if (filterType && t.tx_type !== filterType) return false
    if (filterCustomer && String(t.customer_id) !== filterCustomer) return false
    return true
  })

  const handleConfirm = async (txId) => {
    try {
      await api.post(`/api/transactions/${txId}/confirm`)
      await onRefresh()
    } catch (err) {
      alert(formatApiError(err))
    }
  }

  const handleReject = async (txId) => {
    try {
      await api.post(`/api/transactions/${txId}/reject`)
      await onRefresh()
    } catch (err) {
      alert(formatApiError(err))
    }
  }

  const handleReverseSubmit = async (e) => {
    e.preventDefault()
    setErrMsg('')
    try {
      await api.post(`/api/transactions/${reversingTx.id}/reverse`, { reason })
      setReversingTx(null)
      setReason('')
      await onRefresh()
    } catch (err) {
      setErrMsg(formatApiError(err))
    }
  }

  const handleDeleteTx = async (tx) => {
    if (!window.confirm(`Delete khata entry #${tx.id} (${tx.customer_name}, ${formatPKR(tx.amount)}) permanently?`)) {
      return
    }
    try {
      await api.delete(`/api/transactions/${tx.id}`)
      await onRefresh()
    } catch (err) {
      alert(formatApiError(err))
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-[var(--text-main)]">
            Financial Ledger &amp; Audit
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Immutable credit &amp; payment history. Corrections use audited reversal entries.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenNewEntry('credit')}
          className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs shadow-sm"
        >
          <Plus className="w-4 h-4" />
          <span>New Manual Entry</span>
        </button>
      </div>

      {/* Filters */}
      <div className="saas-card p-4 flex flex-wrap gap-3 items-center">
        <select
          value={filterCustomer}
          onChange={(e) => setFilterCustomer(e.target.value)}
          aria-label="Filter by customer"
          className="saas-input rounded-full px-4 py-2 text-xs"
        >
          <option value="">All Customers</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.full_name}
            </option>
          ))}
        </select>
        <select
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          aria-label="Filter by transaction type"
          className="saas-input rounded-full px-4 py-2 text-xs"
        >
          <option value="">All Types</option>
          <option value="credit">Credit (Udhaar)</option>
          <option value="payment">Payment</option>
          <option value="adjustment">Adjustment</option>
          <option value="reversal">Reversal</option>
        </select>
      </div>

      {/* Table */}
      <div className="saas-card p-6 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-color)] text-[var(--text-secondary)] uppercase">
              <th className="py-2.5 pr-3">ID</th>
              <th className="py-2.5 pr-3">Date &amp; Time</th>
              <th className="py-2.5 pr-3">Customer</th>
              <th className="py-2.5 pr-3">Type</th>
              <th className="py-2.5 pr-3">Source</th>
              <th className="py-2.5 pr-3">Status</th>
              <th className="py-2.5 pr-3">Description</th>
              <th className="py-2.5 pr-3 text-right">Amount</th>
              <th className="py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-color)]">
            {filtered.map((tx) => {
              const isPay = tx.tx_type === 'payment'
              const isCred = tx.tx_type === 'credit'
              return (
                <tr key={tx.id} className="hover:bg-[var(--bg-hover)]/60">
                  <td className="py-3 pr-3 text-[var(--text-secondary)]">#{tx.id}</td>
                  <td className="py-3 pr-3 text-[var(--text-main)] whitespace-nowrap">
                    {tx.tx_date}{' '}
                    <span className="text-[var(--text-secondary)]">{tx.tx_time}</span>
                  </td>
                  <td className="py-3 pr-3 font-semibold text-[var(--text-main)]">
                    {tx.customer_name}
                  </td>
                  <td className="py-3 pr-3">
                    <TxTypeBadge type={tx.tx_type} />
                  </td>
                  <td className="py-3 pr-3 capitalize text-[var(--text-secondary)]">
                    {tx.entry_source}
                  </td>
                  <td className="py-3 pr-3">
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border"
                      style={{
                        backgroundColor:
                          tx.confirmation_status === 'confirmed'
                            ? 'var(--success-bg)'
                            : tx.confirmation_status === 'pending'
                            ? 'var(--warn-bg)'
                            : 'var(--bg-secondary)',
                        borderColor:
                          tx.confirmation_status === 'confirmed'
                            ? 'var(--success-border)'
                            : tx.confirmation_status === 'pending'
                            ? 'var(--warn-border)'
                            : 'var(--border-color)',
                        color:
                          tx.confirmation_status === 'confirmed'
                            ? 'var(--success-text)'
                            : tx.confirmation_status === 'pending'
                            ? 'var(--warn-text)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      {tx.confirmation_status === 'confirmed' ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : (
                        <Clock className="w-3 h-3" />
                      )}
                      {tx.confirmation_status}
                    </span>
                  </td>
                  <td className="py-3 pr-3 text-[var(--text-secondary)] max-w-[240px] truncate">
                    {tx.description}
                  </td>
                  <td
                    className="py-3 pr-3 text-right font-bold whitespace-nowrap"
                    style={{
                      color: isPay
                        ? 'var(--payment-text)'
                        : isCred
                        ? 'var(--credit-text)'
                        : 'var(--text-main)',
                    }}
                  >
                    {isPay ? '- ' : isCred ? '+ ' : ''}
                    {formatPKR(tx.amount)}
                  </td>
                  <td className="py-3 text-right space-x-1 whitespace-nowrap">
                    {tx.confirmation_status === 'pending' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleConfirm(tx.id)}
                          className="btn-primary inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px]"
                        >
                          <Check className="w-3 h-3" /> Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReject(tx.id)}
                          className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px]"
                        >
                          <XCircle className="w-3 h-3" /> Reject
                        </button>
                      </>
                    )}
                    {tx.confirmation_status === 'confirmed' &&
                      tx.tx_type !== 'reversal' &&
                      !tx.reversed_by_tx_id && (
                        <button
                          type="button"
                          onClick={() => {
                            setReversingTx(tx)
                            setErrMsg('')
                          }}
                          className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px]"
                        >
                          <RotateCcw className="w-3 h-3" /> Reverse
                        </button>
                      )}
                    {tx.reversed_by_tx_id && (
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        Reversed (#{tx.reversed_by_tx_id})
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteTx(tx)}
                      title="Delete khata entry"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold border"
                      style={{
                        backgroundColor: 'var(--danger-bg)',
                        borderColor: 'var(--danger-border)',
                        color: 'var(--danger-text)',
                      }}
                    >
                      <Trash2 className="w-3 h-3" /> Delete
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Reversal Modal */}
      {reversingTx && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="animate-modal-pop saas-card w-full max-w-md p-6">
            <h2 className="text-lg font-extrabold text-[var(--text-main)] mb-2">
              Reverse Transaction #{reversingTx.id}
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mb-4">
              Creating a reversal for {reversingTx.customer_name} ({formatPKR(reversingTx.amount)}).
              Original history remains permanently audited.
            </p>
            {errMsg && (
              <div
                role="alert"
                className="mb-3 rounded-lg border p-2 text-xs"
                style={{
                  backgroundColor: 'var(--danger-bg)',
                  borderColor: 'var(--danger-border)',
                  color: 'var(--danger-text)',
                }}
              >
                {errMsg}
              </div>
            )}
            <form onSubmit={handleReverseSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Reason for Reversal *
                </label>
                <input
                  required
                  minLength={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="saas-input w-full rounded-xl px-3 py-2"
                  placeholder="e.g., Wrong amount entered"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReversingTx(null)}
                  className="btn-secondary px-4 py-2 rounded-full"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-full font-bold text-white bg-[#B91C1C] hover:bg-[#991B1B]"
                >
                  Confirm Reversal
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
