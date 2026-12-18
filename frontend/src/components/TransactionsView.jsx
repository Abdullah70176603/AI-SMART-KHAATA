import React, { useState } from 'react'
import { RotateCcw, Check, XCircle, Plus } from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'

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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display-heading text-2xl text-white">FINANCIAL LEDGER &amp; AUDIT</h1>
          <p className="text-xs text-stone-400">
            Immutable credit &amp; payment history. Corrections use audited reversal entries.
          </p>
        </div>
        <button
          onClick={() => onOpenNewEntry('credit')}
          className="inline-flex items-center gap-1.5 rounded-full bg-white text-[#0f0b0a] hover:bg-amber-50 px-4 py-2 text-xs font-bold shadow"
        >
          <Plus className="w-4 h-4 text-[#b91c1c]" />
          New Manual Entry
        </button>
      </div>

      {/* Filters */}
      <div className="luxury-card p-4 flex flex-wrap gap-3 items-center">
        <select
          value={filterCustomer}
          onChange={(e) => setFilterCustomer(e.target.value)}
          className="rounded-full bg-[#0f0b0a] border border-white/10 px-4 py-2 text-xs text-white"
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
          className="rounded-full bg-[#0f0b0a] border border-white/10 px-4 py-2 text-xs text-white"
        >
          <option value="">All Types</option>
          <option value="credit">Credit (Udhaar)</option>
          <option value="payment">Payment</option>
          <option value="adjustment">Adjustment</option>
          <option value="reversal">Reversal</option>
        </select>
      </div>

      {/* Table */}
      <div className="luxury-card p-6 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-white/10 text-stone-400 uppercase">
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
          <tbody className="divide-y divide-white/5">
            {filtered.map((tx) => (
              <tr key={tx.id} className="hover:bg-white/[0.02]">
                <td className="py-3 pr-3 text-stone-400">#{tx.id}</td>
                <td className="py-3 pr-3 text-stone-300">
                  {tx.tx_date} <span className="text-stone-500">{tx.tx_time}</span>
                </td>
                <td className="py-3 pr-3 font-semibold text-white">{tx.customer_name}</td>
                <td className="py-3 pr-3">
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
                <td className="py-3 pr-3 capitalize text-stone-400">{tx.entry_source}</td>
                <td className="py-3 pr-3">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      tx.confirmation_status === 'confirmed'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : tx.confirmation_status === 'pending'
                        ? 'bg-amber-500/25 text-amber-200'
                        : 'bg-stone-700 text-stone-300'
                    }`}
                  >
                    {tx.confirmation_status}
                  </span>
                </td>
                <td className="py-3 pr-3 text-stone-300 max-w-[240px] truncate">
                  {tx.description}
                </td>
                <td className="py-3 pr-3 text-right font-bold text-white">
                  {formatPKR(tx.amount)}
                </td>
                <td className="py-3 text-right space-x-1 whitespace-nowrap">
                  {tx.confirmation_status === 'pending' && (
                    <>
                      <button
                        onClick={() => handleConfirm(tx.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-600 text-white text-[10px] font-bold"
                      >
                        <Check className="w-3 h-3" /> Confirm
                      </button>
                      <button
                        onClick={() => handleReject(tx.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-stone-700 text-stone-200 text-[10px] font-bold"
                      >
                        <XCircle className="w-3 h-3" /> Reject
                      </button>
                    </>
                  )}
                  {tx.confirmation_status === 'confirmed' &&
                    tx.tx_type !== 'reversal' &&
                    !tx.reversed_by_tx_id && (
                      <button
                        onClick={() => {
                          setReversingTx(tx)
                          setErrMsg('')
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 text-stone-200 text-[10px] font-semibold"
                      >
                        <RotateCcw className="w-3 h-3" /> Reverse
                      </button>
                    )}
                  {tx.reversed_by_tx_id && (
                    <span className="text-[10px] text-stone-500">
                      Reversed (#{tx.reversed_by_tx_id})
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Reversal Modal */}
      {reversingTx && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="luxury-card w-full max-w-md p-6">
            <h2 className="font-display-heading text-lg text-white mb-2">
              REVERSE TRANSACTION #{reversingTx.id}
            </h2>
            <p className="text-xs text-stone-300 mb-4">
              Creating a reversal for {reversingTx.customer_name} ({formatPKR(reversingTx.amount)}).
              Original history remains permanently audited.
            </p>
            {errMsg && (
              <div className="mb-3 rounded-lg bg-[#dc2626]/20 border border-[#dc2626] p-2 text-xs text-red-200">
                {errMsg}
              </div>
            )}
            <form onSubmit={handleReverseSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block text-stone-300 mb-1">Reason for Reversal *</label>
                <input
                  required
                  minLength={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                  placeholder="e.g., Wrong amount entered"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReversingTx(null)}
                  className="px-4 py-2 rounded-full bg-white/10 text-stone-200 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-full bg-[#dc2626] text-white font-bold"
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
