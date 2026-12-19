import React, { useState } from 'react'
import {
  Search,
  UserPlus,
  Edit3,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  X,
  History,
  Bell,
  BellOff,
  Trash2,
} from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR, formatDatePK } from '../utils/format'

export default function CustomersView({
  customers,
  selectedCustomer,
  onSelectCustomer,
  onRefresh,
  onOpenNewEntryForCustomer,
}) {
  const [search, setSearch] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [editing, setEditing] = useState(null)
  const [history, setHistory] = useState([])
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({
    full_name: '',
    phone_number: '',
    address: '',
    credit_limit: '20000',
    reminder_enabled: true,
  })

  const filtered = customers.filter(
    (c) =>
      c.full_name.toLowerCase().includes(search.toLowerCase()) ||
      c.phone_number.includes(search),
  )

  const openAdd = () => {
    setEditing(null)
    setError('')
    setForm({
      full_name: '',
      phone_number: '',
      address: '',
      credit_limit: '20000',
      reminder_enabled: true,
    })
    setShowModal(true)
  }

  const openEdit = (cust) => {
    setEditing(cust)
    setError('')
    setForm({
      full_name: cust.full_name,
      phone_number: cust.phone_number,
      address: cust.address || '',
      credit_limit: String(cust.credit_limit),
      reminder_enabled: cust.reminder_enabled,
    })
    setShowModal(true)
  }

  const loadCustomerDetails = async (cust) => {
    onSelectCustomer(cust)
    setLoadingHistory(true)
    try {
      const res = await api.get(`/api/customers/${cust.id}/transactions`)
      setHistory(res.data)
    } catch {
      setHistory([])
    } finally {
      setLoadingHistory(false)
    }
  }

  const handleSave = async (e) => {
    e.preventDefault()
    if (saving) return
    const cleanName = form.full_name.trim()
    if (!cleanName) {
      setError('Customer name cannot be empty.')
      return
    }
    if (!form.phone_number.trim()) {
      setError('Phone number is required.')
      return
    }
    setError('')
    setSuccessMsg('')
    setSaving(true)
    try {
      const payload = {
        ...form,
        full_name: cleanName,
        credit_limit: Number(form.credit_limit),
      }
      let savedCustomer
      if (editing) {
        const res = await api.patch(`/api/customers/${editing.id}`, payload)
        savedCustomer = res.data
        setSuccessMsg(`Updated customer "${savedCustomer.full_name}" successfully.`)
      } else {
        const res = await api.post('/api/customers', payload)
        savedCustomer = res.data
        setSuccessMsg(`Customer "${savedCustomer.full_name}" added and ready for transactions.`)
      }
      setShowModal(false)
      await onRefresh()
      if (savedCustomer) {
        onSelectCustomer(savedCustomer)
      }
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setSaving(false)
    }
  }

  const toggleReminder = async (cust) => {
    try {
      await api.patch(`/api/customers/${cust.id}`, {
        reminder_enabled: !cust.reminder_enabled,
      })
      await onRefresh()
    } catch (err) {
      alert(formatApiError(err))
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-[var(--text-main)]">Customer Directory</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Manage Khata accounts, credit limits &amp; balances
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or phone..."
              aria-label="Search customers"
              className="saas-input pl-9 pr-4 py-2 rounded-full text-sm"
            />
          </div>
          <button
            type="button"
            onClick={openAdd}
            className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs shadow-sm"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add Customer</span>
          </button>
        </div>
      </div>

      {successMsg && (
        <div
          role="status"
          className="rounded-xl px-4 py-2.5 text-xs flex items-center justify-between border"
          style={{
            backgroundColor: 'var(--success-bg)',
            borderColor: 'var(--success-border)',
            color: 'var(--success-text)',
          }}
        >
          <span className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4" />
            {successMsg}
          </span>
          <button
            type="button"
            onClick={() => setSuccessMsg('')}
            aria-label="Dismiss success message"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Customer List */}
        <div className="lg:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((c) => {
            const active = selectedCustomer?.id === c.id
            return (
              <div
                key={c.id}
                onClick={() => loadCustomerDetails(c)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    loadCustomerDetails(c)
                  }
                }}
                className={`saas-card saas-card-hover p-5 cursor-pointer ${
                  active
                    ? 'ring-2 ring-[var(--accent-primary)] border-[var(--accent-primary)]'
                    : 'hover:border-[var(--accent-primary)]/50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-base text-[var(--text-main)]">{c.full_name}</h3>
                      {c.is_demo && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] text-[var(--text-main)] font-semibold">
                          DEMO
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)]">{c.phone_number}</p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      openEdit(c)
                    }}
                    className="p-1.5 rounded-lg bg-[var(--bg-main)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-main)] border border-[var(--border-color)]"
                    title="Edit Customer"
                    aria-label={`Edit ${c.full_name}`}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="mt-4 flex items-end justify-between">
                  <div>
                    <span className="text-[11px] text-[var(--text-secondary)] uppercase font-semibold block">
                      Outstanding
                    </span>
                    <span className="text-xl font-extrabold text-[var(--text-main)]">
                      {formatPKR(c.current_balance)}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[11px] text-[var(--text-secondary)] block">
                      Limit: {formatPKR(c.credit_limit)}
                    </span>
                    {c.over_limit ? (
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
                    ) : c.near_limit ? (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border mt-0.5"
                        style={{
                          backgroundColor: 'var(--warn-bg)',
                          borderColor: 'var(--warn-border)',
                          color: 'var(--warn-text)',
                        }}
                      >
                        <AlertTriangle className="w-3 h-3" /> {c.utilization_pct}% NEAR LIMIT
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <CheckCircle2 className="w-3 h-3 text-[var(--success-text)]" />
                        {c.utilization_pct}% used
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-3 h-2 rounded-full bg-[var(--bg-main)] border border-[var(--border-color)] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(0, c.utilization_pct))}%`,
                      backgroundColor: c.over_limit
                        ? 'var(--danger-text)'
                        : c.near_limit
                        ? 'var(--warn-text)'
                        : 'var(--accent-primary)',
                    }}
                  />
                </div>

                <div className="mt-3 pt-3 border-t border-[var(--border-color)] flex items-center justify-end text-[11px]">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleReminder(c)
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full font-semibold border transition"
                    style={{
                      backgroundColor: c.reminder_enabled
                        ? 'var(--bg-panel)'
                        : 'var(--danger-bg)',
                      borderColor: c.reminder_enabled
                        ? 'var(--border-color)'
                        : 'var(--danger-border)',
                      color: c.reminder_enabled ? 'var(--text-main)' : 'var(--danger-text)',
                    }}
                  >
                    {c.reminder_enabled ? (
                      <Bell className="w-3 h-3" />
                    ) : (
                      <BellOff className="w-3 h-3" />
                    )}
                    Reminders: {c.reminder_enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            )
          })}
        </div>

        {/* Customer Details & History Panel */}
        <div className="saas-card p-6 h-fit sticky top-20">
          {selectedCustomer ? (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-lg font-extrabold text-[var(--text-main)]">
                    {selectedCustomer.full_name}
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    ID #{selectedCustomer.id} • Joined {formatDatePK(selectedCustomer.created_at)}
                  </p>
                </div>
                {selectedCustomer.is_demo && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-secondary)] text-[var(--text-main)] font-bold">
                    DEMO RECORD
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="saas-panel p-3">
                  <span className="text-[var(--text-secondary)] block">Lifetime Credit (+)</span>
                  <span className="font-bold text-[var(--text-main)] text-sm">
                    {formatPKR(selectedCustomer.total_credit)}
                  </span>
                </div>
                <div className="saas-panel p-3">
                  <span className="text-[var(--text-secondary)] block">Lifetime Payments (-)</span>
                  <span className="font-bold text-sm" style={{ color: 'var(--payment-text)' }}>
                    {formatPKR(selectedCustomer.total_payments)}
                  </span>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onOpenNewEntryForCustomer(selectedCustomer.id, 'credit')}
                  className="btn-primary flex-1 rounded-full py-2 text-xs"
                >
                  + Add Credit
                </button>
                <button
                  type="button"
                  onClick={() => onOpenNewEntryForCustomer(selectedCustomer.id, 'payment')}
                  className="btn-secondary flex-1 rounded-full py-2 text-xs"
                >
                  - Payment
                </button>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    setError('')
                    setSuccessMsg('')
                    try {
                      const r = await api.post(`/api/whatsapp/send-customer/${selectedCustomer.id}`, {})
                      setSuccessMsg(`WhatsApp balance reminder submitted to ${r.data.to}.`)
                    } catch (err) {
                      setError(formatApiError(err))
                    }
                  }}
                  className="btn-secondary flex-1 rounded-full py-1.5 text-xs"
                >
                  Send WhatsApp Balance Notice
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (
                      !window.confirm(
                        `Delete customer "${selectedCustomer.full_name}" and all their khata/transactions permanently?`,
                      )
                    ) {
                      return
                    }
                    setError('')
                    setSuccessMsg('')
                    try {
                      await api.delete(`/api/customers/${selectedCustomer.id}`)
                      setSuccessMsg(`Deleted customer "${selectedCustomer.full_name}".`)
                      onSelectCustomer(null)
                      setHistory([])
                      await onRefresh()
                    } catch (err) {
                      setError(formatApiError(err))
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold border transition"
                  style={{
                    backgroundColor: 'var(--danger-bg)',
                    borderColor: 'var(--danger-border)',
                    color: 'var(--danger-text)',
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-main)] mb-2">
                  <History className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  <span>Transaction History</span>
                </div>
                {loadingHistory ? (
                  <p className="text-xs text-[var(--text-secondary)]">Loading history...</p>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {history.map((tx) => {
                      const isPay = tx.tx_type === 'payment'
                      return (
                        <div
                          key={tx.id}
                          className="rounded-xl bg-[var(--bg-main)] border border-[var(--border-color)] p-2.5 text-xs flex justify-between items-center gap-2"
                        >
                          <div>
                            <span className="font-bold text-[var(--text-main)] uppercase text-[10px]">
                              {tx.tx_type}
                            </span>
                            <span className="text-[var(--text-secondary)] ml-2">{tx.tx_date}</span>
                            <p className="text-[var(--text-secondary)] truncate max-w-[170px]">
                              {tx.description}
                            </p>
                          </div>
                          <div className="text-right flex items-center gap-2">
                            <div>
                              <span
                                className="font-bold"
                                style={{
                                  color: isPay ? 'var(--payment-text)' : 'var(--credit-text)',
                                }}
                              >
                                {isPay ? '- ' : '+ '}
                                {formatPKR(tx.amount)}
                              </span>
                              <span className="block text-[10px] text-[var(--text-secondary)]">
                                {tx.confirmation_status}
                              </span>
                            </div>
                            <button
                              type="button"
                              title="Delete khata entry"
                              onClick={async () => {
                                if (!window.confirm(`Delete khata entry #${tx.id} (${formatPKR(tx.amount)}) permanently?`)) {
                                  return
                                }
                                setError('')
                                setSuccessMsg('')
                                try {
                                  await api.delete(`/api/transactions/${tx.id}`)
                                  setSuccessMsg(`Deleted khata entry #${tx.id}.`)
                                  await onRefresh()
                                  await loadCustomerDetails(selectedCustomer)
                                } catch (err) {
                                  setError(formatApiError(err))
                                }
                              }}
                              className="p-1.5 rounded-lg border hover:opacity-80"
                              style={{
                                backgroundColor: 'var(--danger-bg)',
                                borderColor: 'var(--danger-border)',
                                color: 'var(--danger-text)',
                              }}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                    {history.length === 0 && (
                      <p className="text-xs text-[var(--text-secondary)]">
                        Click a customer card to inspect ledger.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="text-center py-10 text-[var(--text-secondary)] text-xs">
              Select a customer to view detailed Khata history, credit limit utilization, and quick actions.
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit Customer Modal */}
      {showModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="animate-modal-pop saas-card w-full max-w-md p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-extrabold text-[var(--text-main)]">
                {editing ? 'Edit Customer' : 'Add New Customer'}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                aria-label="Close modal"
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
            <form onSubmit={handleSave} className="space-y-3 text-xs">
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Full Name *
                </label>
                <input
                  required
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  className="saas-input w-full rounded-xl px-3 py-2"
                  placeholder="e.g., Muhammad Hamza"
                />
              </div>
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Phone Number *
                </label>
                <input
                  required
                  value={form.phone_number}
                  onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
                  className="saas-input w-full rounded-xl px-3 py-2"
                  placeholder="03001234567"
                />
              </div>
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Credit Limit (PKR) *
                </label>
                <input
                  required
                  type="number"
                  min="500"
                  step="100"
                  value={form.credit_limit}
                  onChange={(e) => setForm({ ...form, credit_limit: e.target.value })}
                  className="saas-input w-full rounded-xl px-3 py-2"
                />
              </div>
              <div>
                <label className="block text-[var(--text-main)] font-semibold mb-1">
                  Address (Optional)
                </label>
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="saas-input w-full rounded-xl px-3 py-2"
                  placeholder="Shop / House / Street"
                />
              </div>
              <div className="flex items-center justify-end pt-2">
                <label className="flex items-center gap-2 text-[var(--text-main)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.reminder_enabled}
                    onChange={(e) => setForm({ ...form, reminder_enabled: e.target.checked })}
                  />
                  <span>Reminders Enabled</span>
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="btn-secondary px-4 py-2 rounded-full"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="btn-primary px-5 py-2 rounded-full flex items-center gap-1.5 disabled:opacity-60"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{saving ? 'Saving...' : 'Save Customer'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
