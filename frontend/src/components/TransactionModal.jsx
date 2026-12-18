import React, { useState, useEffect } from 'react'
import { X, ShieldCheck } from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'

export default function TransactionModal({
  isOpen,
  onClose,
  customers,
  initialType = 'credit',
  initialCustomerId = '',
  onSuccess,
}) {
  const [customerId, setCustomerId] = useState(initialCustomerId)
  const [txType, setTxType] = useState(initialType)
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const [sendWhatsapp, setSendWhatsapp] = useState(true)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (isOpen) {
      setTxType(initialType || 'credit')
      setCustomerId(initialCustomerId || (customers[0]?.id ? String(customers[0].id) : ''))
      setAmount('')
      setDescription('')
      setPaymentMethod('cash')
      setSendWhatsapp(true)
      setError('')
    }
  }, [isOpen, initialType, initialCustomerId, customers])

  if (!isOpen) return null

  const selectedCust = customers.find((c) => String(c.id) === String(customerId))

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      await api.post('/api/transactions', {
        customer_id: Number(customerId),
        tx_type: txType,
        amount: Number(amount),
        description: description.trim() || `${txType} entry`,
        entry_source: 'manual',
        confirmation_status: 'confirmed',
        payment_method: paymentMethod,
        send_whatsapp: sendWhatsapp,
      })
      await onSuccess()
      onClose()
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="luxury-card w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display-heading text-lg text-white">RECORD TRANSACTION</h2>
          <button onClick={onClose} className="text-stone-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="mb-3 rounded-lg bg-[#dc2626]/20 border border-[#dc2626] p-2.5 text-xs text-red-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block text-stone-300 mb-1">Customer *</label>
            <select
              required
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2.5 text-white"
            >
              <option value="">Select Customer</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.full_name} (Bal: {formatPKR(c.current_balance)})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {['credit', 'payment', 'adjustment'].map((typeOpt) => (
              <button
                key={typeOpt}
                type="button"
                onClick={() => setTxType(typeOpt)}
                className={`py-2 rounded-xl font-bold uppercase border transition ${
                  txType === typeOpt
                    ? 'bg-[#b91c1c] border-amber-400/50 text-white'
                    : 'bg-[#0f0b0a] border-white/10 text-stone-300'
                }`}
              >
                {typeOpt}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-stone-300 mb-1">Amount (PKR) *</label>
            <input
              required
              type="number"
              step="0.01"
              min={txType === 'adjustment' ? undefined : '1'}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g., 1580"
              className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2.5 text-white text-sm font-semibold"
            />
          </div>

          {txType === 'payment' && (
            <div>
              <label className="block text-stone-300 mb-1">Payment Method</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
              >
                <option value="cash">Cash</option>
                <option value="jazzcash">JazzCash</option>
                <option value="easypaisa">EasyPaisa</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
            </div>
          )}

          <div>
            <label className="block text-stone-300 mb-1">Description / Items</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g., Atta, Sugar, Cooking Oil"
              className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
            />
          </div>

          {selectedCust && (
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3 text-[11px] text-stone-300">
              <div className="flex justify-between">
                <span>Current Balance:</span>
                <span className="font-bold text-white">{formatPKR(selectedCust.current_balance)}</span>
              </div>
              <div className="flex justify-between mt-1">
                <span>WhatsApp Consent:</span>
                <span className={selectedCust.whatsapp_consent ? 'text-emerald-400' : 'text-stone-500'}>
                  {selectedCust.whatsapp_consent ? 'Opted In' : 'Not Opted In'}
                </span>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-stone-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={sendWhatsapp}
              onChange={(e) => setSendWhatsapp(e.target.checked)}
            />
            <span>Trigger WhatsApp notification (if customer consented &amp; UltraMsg configured)</span>
          </label>

          <div className="flex justify-end gap-2 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-full bg-white/10 text-stone-200 font-semibold"
            >
              Cancel
            </button>
            <button
              disabled={submitting}
              type="submit"
              className="px-5 py-2 rounded-full bg-white text-[#0f0b0a] font-bold flex items-center gap-1.5 disabled:opacity-60"
            >
              <ShieldCheck className="w-4 h-4 text-[#b91c1c]" />
              {submitting ? 'Saving...' : 'Confirm & Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
