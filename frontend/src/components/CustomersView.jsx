import React, { useState } from 'react'
import { Search, UserPlus, Edit3, ShieldAlert, CheckCircle2, X, History } from 'lucide-react'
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
  const [form, setForm] = useState({
    full_name: '',
    phone_number: '',
    whatsapp_number: '',
    address: '',
    credit_limit: '20000',
    whatsapp_consent: true,
    reminder_enabled: true,
  })

  const filtered = customers.filter(
    (c) =>
      c.full_name.toLowerCase().includes(search.toLowerCase()) ||
      c.phone_number.includes(search) ||
      c.whatsapp_number.includes(search),
  )

  const openAdd = () => {
    setEditing(null)
    setError('')
    setForm({
      full_name: '',
      phone_number: '',
      whatsapp_number: '',
      address: '',
      credit_limit: '20000',
      whatsapp_consent: true,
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
      whatsapp_number: cust.whatsapp_number,
      address: cust.address || '',
      credit_limit: String(cust.credit_limit),
      whatsapp_consent: cust.whatsapp_consent,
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
    setError('')
    try {
      const payload = {
        ...form,
        credit_limit: Number(form.credit_limit),
        whatsapp_number: form.whatsapp_number.trim() || form.phone_number.trim(),
      }
      if (editing) {
        await api.patch(`/api/customers/${editing.id}`, payload)
      } else {
        await api.post('/api/customers', payload)
      }
      setShowModal(false)
      await onRefresh()
    } catch (err) {
      setError(formatApiError(err))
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
          <h1 className="font-display-heading text-2xl text-white">CUSTOMER DIRECTORY</h1>
          <p className="text-xs text-stone-400">
            Manage Khata accounts, credit limits, WhatsApp consent &amp; balances
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or phone..."
              className="pl-9 pr-4 py-2 rounded-full bg-[#0f0b0a] border border-white/10 text-sm text-white focus:outline-none focus:border-amber-400/50"
            />
          </div>
          <button
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 rounded-full bg-white text-[#0f0b0a] hover:bg-amber-50 px-4 py-2 text-xs font-bold shadow"
          >
            <UserPlus className="w-4 h-4 text-[#b91c1c]" />
            Add Customer
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Customer List */}
        <div className="lg:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((c) => {
            const active = selectedCustomer?.id === c.id
            return (
              <div
                key={c.id}
                onClick={() => loadCustomerDetails(c)}
                className={`luxury-card p-5 cursor-pointer transition border ${
                  active ? 'border-amber-400/60 ring-1 ring-amber-400/30' : 'hover:border-white/20'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-base text-white">{c.full_name}</h3>
                      {c.is_demo && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold">
                          DEMO
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-stone-400">{c.phone_number}</p>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      openEdit(c)
                    }}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-stone-300"
                    title="Edit Customer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="mt-4 flex items-end justify-between">
                  <div>
                    <span className="text-[11px] text-stone-400 uppercase block">Outstanding</span>
                    <span className="text-xl font-bold text-amber-300">
                      {formatPKR(c.current_balance)}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[11px] text-stone-400 block">
                      Limit: {formatPKR(c.credit_limit)}
                    </span>
                    {c.over_limit ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#dc2626] text-white">
                        <ShieldAlert className="w-3 h-3" /> OVER LIMIT
                      </span>
                    ) : c.near_limit ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300">
                        {c.utilization_pct}% USED
                      </span>
                    ) : (
                      <span className="text-[10px] text-stone-400">{c.utilization_pct}% used</span>
                    )}
                  </div>
                </div>

                <div className="mt-3 h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      c.over_limit ? 'bg-[#dc2626]' : c.near_limit ? 'bg-amber-400' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(0, c.utilization_pct))}%` }}
                  />
                </div>

                <div className="mt-3 pt-3 border-t border-white/5 flex items-center justify-between text-[11px]">
                  <span className={c.whatsapp_consent ? 'text-emerald-400' : 'text-stone-500'}>
                    {c.whatsapp_consent ? 'WhatsApp Opt-In ✓' : 'No WA Consent'}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleReminder(c)
                    }}
                    className={`px-2 py-0.5 rounded-full font-semibold ${
                      c.reminder_enabled
                        ? 'bg-white/10 text-stone-200'
                        : 'bg-red-950/60 text-red-300'
                    }`}
                  >
                    Reminders: {c.reminder_enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            )
          })}
        </div>

        {/* Customer Details & History Panel */}
        <div className="luxury-card p-6 h-fit sticky top-20">
          {selectedCustomer ? (
            <div className="space-y-4">
              <div className="flex items-start justify-between">
                <div>
                  <h2 className="font-display-heading text-lg text-white">
                    {selectedCustomer.full_name}
                  </h2>
                  <p className="text-xs text-stone-400">
                    ID #{selectedCustomer.id} • Joined {formatDatePK(selectedCustomer.created_at)}
                  </p>
                </div>
                {selectedCustomer.is_demo && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold">
                    DEMO RECORD
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl bg-white/[0.03] p-3">
                  <span className="text-stone-400 block">Lifetime Credit</span>
                  <span className="font-bold text-white text-sm">
                    {formatPKR(selectedCustomer.total_credit)}
                  </span>
                </div>
                <div className="rounded-xl bg-white/[0.03] p-3">
                  <span className="text-stone-400 block">Lifetime Payments</span>
                  <span className="font-bold text-emerald-400 text-sm">
                    {formatPKR(selectedCustomer.total_payments)}
                  </span>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={() => onOpenNewEntryForCustomer(selectedCustomer.id, 'credit')}
                  className="flex-1 rounded-full bg-[#b91c1c] hover:bg-[#7b1110] text-white py-2 text-xs font-bold transition"
                >
                  + Add Credit
                </button>
                <button
                  onClick={() => onOpenNewEntryForCustomer(selectedCustomer.id, 'payment')}
                  className="flex-1 rounded-full bg-white text-[#0f0b0a] hover:bg-amber-50 py-2 text-xs font-bold transition"
                >
                  + Payment
                </button>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-300 mb-2">
                  <History className="w-3.5 h-3.5 text-amber-400" />
                  <span>Transaction History</span>
                </div>
                {loadingHistory ? (
                  <p className="text-xs text-stone-400">Loading history...</p>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {history.map((tx) => (
                      <div
                        key={tx.id}
                        className="rounded-lg bg-white/[0.03] border border-white/5 p-2.5 text-xs flex justify-between items-center"
                      >
                        <div>
                          <span className="font-semibold text-white uppercase text-[10px]">
                            {tx.tx_type}
                          </span>
                          <span className="text-stone-400 ml-2">{tx.tx_date}</span>
                          <p className="text-stone-300 truncate max-w-[170px]">{tx.description}</p>
                        </div>
                        <div className="text-right">
                          <span
                            className={`font-bold ${
                              tx.tx_type === 'payment' ? 'text-emerald-400' : 'text-amber-300'
                            }`}
                          >
                            {formatPKR(tx.amount)}
                          </span>
                          <span className="block text-[10px] text-stone-400">
                            {tx.confirmation_status}
                          </span>
                        </div>
                      </div>
                    ))}
                    {history.length === 0 && (
                      <p className="text-xs text-stone-500">Click a customer card to inspect ledger.</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="text-center py-10 text-stone-400 text-xs">
              Select a customer to view detailed Khata history, credit limit utilization, and quick actions.
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit Customer Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="luxury-card w-full max-w-md p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display-heading text-lg text-white">
                {editing ? 'EDIT CUSTOMER' : 'ADD NEW CUSTOMER'}
              </h2>
              <button onClick={() => setShowModal(false)} className="text-stone-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            {error && (
              <div className="mb-3 rounded-lg bg-[#dc2626]/20 border border-[#dc2626] p-2.5 text-xs text-red-200">
                {error}
              </div>
            )}
            <form onSubmit={handleSave} className="space-y-3 text-xs">
              <div>
                <label className="block text-stone-300 mb-1">Full Name *</label>
                <input
                  required
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                  placeholder="e.g., Muhammad Hamza"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-stone-300 mb-1">Phone Number *</label>
                  <input
                    required
                    value={form.phone_number}
                    onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
                    className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                    placeholder="03001234567"
                  />
                </div>
                <div>
                  <label className="block text-stone-300 mb-1">WhatsApp Number</label>
                  <input
                    value={form.whatsapp_number}
                    onChange={(e) => setForm({ ...form, whatsapp_number: e.target.value })}
                    className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                    placeholder="Same as phone"
                  />
                </div>
              </div>
              <div>
                <label className="block text-stone-300 mb-1">Credit Limit (PKR) *</label>
                <input
                  required
                  type="number"
                  min="500"
                  step="100"
                  value={form.credit_limit}
                  onChange={(e) => setForm({ ...form, credit_limit: e.target.value })}
                  className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-stone-300 mb-1">Address (Optional)</label>
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full rounded-xl bg-[#0f0b0a] border border-white/10 px-3 py-2 text-white"
                  placeholder="Shop / House / Street"
                />
              </div>
              <div className="flex items-center justify-between pt-2">
                <label className="flex items-center gap-2 text-stone-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.whatsapp_consent}
                    onChange={(e) => setForm({ ...form, whatsapp_consent: e.target.checked })}
                  />
                  <span>WhatsApp Consent Opt-In</span>
                </label>
                <label className="flex items-center gap-2 text-stone-200 cursor-pointer">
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
                  className="px-4 py-2 rounded-full bg-white/10 text-stone-200 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-full bg-white text-[#0f0b0a] font-bold flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#b91c1c]" />
                  Save Customer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
