import React, { useState, useEffect, useRef } from 'react'
import { UserPlus, CheckCircle2, ChevronDown } from 'lucide-react'
import api, { formatApiError } from '../api/client'
import { formatPKR } from '../utils/format'

export default function CustomerCombobox({
  customers,
  selectedCustomerId,
  onSelectCustomerId,
  initialTypedName = '',
  onCustomerCreated,
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [creatingNew, setCreatingNew] = useState(false)
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [newLimit, setNewLimit] = useState('20000')
  const [newConsent, setNewConsent] = useState(true)
  const [createErr, setCreateErr] = useState('')
  const [createSuccess, setCreateSuccess] = useState('')
  const [savingNew, setSavingNew] = useState(false)
  const containerRef = useRef(null)

  const selectedCust = customers.find((c) => String(c.id) === String(selectedCustomerId))

  useEffect(() => {
    if (selectedCust) {
      setQuery(selectedCust.full_name)
    } else if (initialTypedName) {
      setQuery(initialTypedName)
    } else if (!selectedCustomerId) {
      setQuery('')
    }
  }, [selectedCustomerId, selectedCust, initialTypedName])

  useEffect(() => {
    const onDocClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  const trimmed = query.trim()
  const filtered = trimmed
    ? customers.filter(
        (c) =>
          c.full_name.toLowerCase().includes(trimmed.toLowerCase()) ||
          c.phone_number.includes(trimmed),
      )
    : customers

  const handleInputChange = (e) => {
    const val = e.target.value
    setQuery(val)
    setOpen(true)
    setCreateSuccess('')
    if (selectedCustomerId && selectedCust && val !== selectedCust.full_name) {
      onSelectCustomerId('')
    }
  }

  const pickExisting = (c) => {
    onSelectCustomerId(String(c.id))
    setQuery(c.full_name)
    setOpen(false)
    setCreatingNew(false)
    setCreateErr('')
  }

  const startQuickCreate = () => {
    setNewName(trimmed)
    setNewPhone('')
    setNewLimit('20000')
    setNewConsent(true)
    setCreateErr('')
    setCreatingNew(true)
    setOpen(false)
  }

  const submitQuickCreate = async () => {
    const cleanName = newName.trim()
    if (!cleanName) {
      setCreateErr('Customer name cannot be empty.')
      return
    }
    if (!newPhone.trim()) {
      setCreateErr('Phone number is required for a new customer (e.g. 03001234567).')
      return
    }
    setCreateErr('')
    setSavingNew(true)
    try {
      const res = await api.post('/api/customers', {
        full_name: cleanName,
        phone_number: newPhone.trim(),
        whatsapp_number: newPhone.trim(),
        credit_limit: Number(newLimit) || 20000,
        whatsapp_consent: newConsent,
        reminder_enabled: true,
      })
      const created = res.data
      setCreatingNew(false)
      setCreateSuccess(`Added "${created.full_name}" successfully!`)
      if (onCustomerCreated) {
        await onCustomerCreated(created)
      }
      onSelectCustomerId(String(created.id))
      setQuery(created.full_name)
    } catch (err) {
      setCreateErr(formatApiError(err))
    } finally {
      setSavingNew(false)
    }
  }

  return (
    <div ref={containerRef} className="relative space-y-2">
      <div className="relative">
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={handleInputChange}
          placeholder="Type any new or existing customer name (English / اردو)..."
          className="saas-input w-full rounded-xl px-3 py-2.5 pr-8 text-xs"
        />
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="absolute right-2.5 top-2.5 text-[var(--text-secondary)] hover:text-[var(--text-main)]"
          tabIndex={-1}
          aria-label="Toggle customer suggestions"
        >
          <ChevronDown className="w-4 h-4" />
        </button>

        {open && (
          <div className="animate-dropdown-in absolute z-50 mt-1 w-full rounded-xl bg-[var(--bg-card)] border border-[var(--border-strong)] shadow-xl max-h-52 overflow-y-auto">
            {filtered.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => pickExisting(c)}
                className="w-full text-left px-3 py-2 text-xs hover:bg-[var(--bg-hover)] flex items-center justify-between border-b border-[var(--border-color)] last:border-b-0"
              >
                <div>
                  <span className="font-semibold text-[var(--text-main)] block">{c.full_name}</span>
                  <span className="text-[10px] text-[var(--text-secondary)]">{c.phone_number}</span>
                </div>
                <span className="text-[11px] font-bold text-[var(--accent-primary)]">
                  {formatPKR(c.current_balance)}
                </span>
              </button>
            ))}

            <button
              type="button"
              onClick={startQuickCreate}
              className="w-full text-left px-3 py-2.5 text-xs bg-[var(--bg-panel)] hover:bg-[var(--bg-secondary)] text-[var(--accent-primary)] font-bold flex items-center gap-2 border-t border-[var(--border-color)]"
            >
              <UserPlus className="w-3.5 h-3.5 shrink-0" />
              <span>
                {trimmed ? `Create new customer "${trimmed}"` : 'Create new customer...'}
              </span>
            </button>
          </div>
        )}
      </div>

      {!selectedCustomerId && trimmed && !creatingNew && (
        <div
          className="flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px]"
          style={{
            backgroundColor: 'var(--warn-bg)',
            borderColor: 'var(--warn-border)',
            color: 'var(--warn-text)',
          }}
        >
          <span>&ldquo;{trimmed}&rdquo; is not selected from list yet.</span>
          <button
            type="button"
            onClick={startQuickCreate}
            className="font-bold underline ml-2 shrink-0"
          >
            + Add as New Customer
          </button>
        </div>
      )}

      {createSuccess && (
        <div
          className="rounded-lg border px-2.5 py-1.5 text-[11px] flex items-center gap-1.5"
          style={{
            backgroundColor: 'var(--success-bg)',
            borderColor: 'var(--success-border)',
            color: 'var(--success-text)',
          }}
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{createSuccess}</span>
        </div>
      )}

      {creatingNew && (
        <div className="saas-panel p-3 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-[var(--accent-primary)] text-[11px] uppercase">
              Quick Add New Customer
            </span>
            <button
              type="button"
              onClick={() => setCreatingNew(false)}
              className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
            >
              Cancel
            </button>
          </div>
          {createErr && (
            <div
              className="rounded-lg border px-2.5 py-1.5 text-[11px]"
              style={{
                backgroundColor: 'var(--danger-bg)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger-text)',
              }}
            >
              {createErr}
            </div>
          )}
          <div>
            <label className="block text-[var(--text-main)] font-semibold mb-1 text-[11px]">
              Customer Name *
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="English or اردو name"
              className="saas-input w-full rounded-lg px-2.5 py-1.5"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[var(--text-main)] font-semibold mb-1 text-[11px]">
                Phone Number *
              </label>
              <input
                type="text"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="03001234567"
                className="saas-input w-full rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="block text-[var(--text-main)] font-semibold mb-1 text-[11px]">
                Credit Limit (PKR)
              </label>
              <input
                type="number"
                min="500"
                step="100"
                value={newLimit}
                onChange={(e) => setNewLimit(e.target.value)}
                className="saas-input w-full rounded-lg px-2.5 py-1.5"
              />
            </div>
          </div>
          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-main)] cursor-pointer">
              <input
                type="checkbox"
                checked={newConsent}
                onChange={(e) => setNewConsent(e.target.checked)}
              />
              <span>WhatsApp Opt-In</span>
            </label>
            <button
              type="button"
              disabled={savingNew}
              onClick={submitQuickCreate}
              className="btn-primary rounded-full px-3.5 py-1.5 text-[11px] disabled:opacity-50"
            >
              {savingNew ? 'Saving...' : 'Save Customer'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
