import React, { useState, useEffect } from 'react'
import { X, ShieldCheck } from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'
import CustomerCombobox from './CustomerCombobox'

export default function TransactionModal({
  isOpen,
  onClose,
  customers,
  initialType = 'credit',
  initialCustomerId = '',
  onSuccess,
  onCustomerCreated,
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
    if (!customerId) {
      setError('Please select an existing customer or create a new customer above.')
      return
    }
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
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="animate-modal-pop saas-card w-full max-w-md p-6 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-extrabold text-[var(--text-main)]">Record Transaction</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close transaction modal"
            className="p-1 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-3 rounded-lg border p-2.5 text-xs"
            style={{
              backgroundColor: 'var(--danger-bg)',
              borderColor: 'var(--danger-border)',
              color: 'var(--danger-text)',
            }}
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--text-main)] font-semibold mb-1">Customer *</label>
            <CustomerCombobox
              customers={customers}
              selectedCustomerId={customerId}
              onSelectCustomerId={setCustomerId}
              onCustomerCreated={onCustomerCreated}
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            {['credit', 'payment', 'adjustment'].map((typeOpt) => (
              <button
                key={typeOpt}
                type="button"
                onClick={() => setTxType(typeOpt)}
                aria-pressed={txType === typeOpt}
                className={`py-2 rounded-xl font-bold uppercase border transition ${
                  txType === typeOpt
                    ? 'btn-primary border-[var(--accent-primary)]'
                    : 'bg-[var(--bg-main)] border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                }`}
              >
                {typeOpt}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-[var(--text-main)] font-semibold mb-1">
              Amount (PKR) *
            </label>
            <input
              required
              type="number"
              step="0.01"
              min={txType === 'adjustment' ? undefined : '1'}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g., 1580"
              className="saas-input w-full rounded-xl px-3 py-2.5 text-sm font-bold"
            />
          </div>

          {txType === 'payment' && (
            <div>
              <label className="block text-[var(--text-main)] font-semibold mb-1">
                Payment Method
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="saas-input w-full rounded-xl px-3 py-2"
              >
                <option value="cash">Cash</option>
                <option value="jazzcash">JazzCash</option>
                <option value="easypaisa">EasyPaisa</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
            </div>
          )}

          <div>
            <label className="block text-[var(--text-main)] font-semibold mb-1">
              Description / Items
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g., Atta, Sugar, Cooking Oil"
              className="saas-input w-full rounded-xl px-3 py-2"
            />
          </div>

          {selectedCust && (
            <div className="saas-panel p-3 text-[11px]">
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Current Balance:</span>
                <span className="font-bold text-[var(--text-main)]">
                  {formatPKR(selectedCust.current_balance)}
                </span>
              </div>
              <div className="flex justify-between mt-1">
                <span className="text-[var(--text-secondary)]">WhatsApp Consent:</span>
                <span
                  className="font-semibold"
                  style={{
                    color: selectedCust.whatsapp_consent
                      ? 'var(--success-text)'
                      : 'var(--text-secondary)',
                  }}
                >
                  {selectedCust.whatsapp_consent ? 'Opted In' : 'Not Opted In'}
                </span>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-[var(--text-main)] cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={sendWhatsapp}
              onChange={(e) => setSendWhatsapp(e.target.checked)}
            />
            <span>Trigger WhatsApp notification (if customer consented &amp; UltraMsg configured)</span>
          </label>

          <div className="flex justify-end gap-2 pt-3">
            <button type="button" onClick={onClose} className="btn-secondary px-4 py-2 rounded-full">
              Cancel
            </button>
            <button
              disabled={submitting}
              type="submit"
              className="btn-primary px-5 py-2 rounded-full flex items-center gap-1.5 disabled:opacity-60"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{submitting ? 'Saving...' : 'Confirm & Save'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
