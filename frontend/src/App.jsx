import React, { useEffect, useState, useCallback, useRef } from 'react'
import { AlertCircle } from 'lucide-react'
import api from './api/client'
import Navbar, { TopHeader } from './components/Navbar'
import DashboardView from './components/DashboardView'
import CustomersView from './components/CustomersView'
import TransactionsView from './components/TransactionsView'
import AIHubView from './components/AIHubView'
import MLAnalyticsView from './components/MLAnalyticsView'
import TransactionModal from './components/TransactionModal'

const CACHE_KEY = 'aj_store_cache_v1'

function readDashboardCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writeDashboardCache(patch) {
  try {
    const existing = readDashboardCache() || {}
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ ...existing, ...patch, cachedAt: Date.now() }),
    )
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const initialCache = useRef(readDashboardCache()).current
  const [activeTab, setActiveTab] = useState('dashboard')
  const [health, setHealth] = useState(initialCache?.health ?? null)
  const [summary, setSummary] = useState(initialCache?.summary ?? null)
  const [customers, setCustomers] = useState(initialCache?.customers ?? [])
  const [transactions, setTransactions] = useState(initialCache?.transactions ?? [])
  const [selectedCustomer, setSelectedCustomer] = useState(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [modalType, setModalType] = useState('credit')
  const [modalCustomerId, setModalCustomerId] = useState('')
  const [backendError, setBackendError] = useState('')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const fetchControllerRef = useRef(null)

  const fetchAll = useCallback(async () => {
    if (fetchControllerRef.current) {
      fetchControllerRef.current.abort()
    }
    const controller = new AbortController()
    fetchControllerRef.current = controller
    const reqOpts = { timeout: 12000, signal: controller.signal }

    setBackendError('')

    const pHealth = api.get('/api/health', reqOpts).then((res) => {
      if (controller.signal.aborted) return res.data
      setHealth(res.data)
      writeDashboardCache({ health: res.data })
      return res.data
    })

    const pSummary = api.get('/api/dashboard/summary', reqOpts).then((res) => {
      if (controller.signal.aborted) return res.data
      setSummary(res.data)
      writeDashboardCache({ summary: res.data })
      return res.data
    })

    const pCustomers = api.get('/api/customers', reqOpts).then((res) => {
      if (controller.signal.aborted) return res.data
      setCustomers(res.data)
      writeDashboardCache({ customers: res.data })
      setSelectedCustomer((prev) => {
        if (!prev) return null
        return res.data.find((c) => c.id === prev.id) || null
      })
      return res.data
    })

    const pTransactions = api.get('/api/transactions?limit=150', reqOpts).then((res) => {
      if (controller.signal.aborted) return res.data
      setTransactions(res.data)
      writeDashboardCache({ transactions: res.data })
      return res.data
    })

    const results = await Promise.allSettled([pHealth, pSummary, pCustomers, pTransactions])
    if (controller.signal.aborted) return

    const failedCount = results.filter((r) => r.status === 'rejected').length
    if (failedCount === results.length) {
      setBackendError('Unable to reach backend API. Showing last cached data if available.')
    } else if (failedCount > 0 && results[1].status === 'rejected') {
      setBackendError('Dashboard summary refresh timed out. Other sections remain active.')
    }
  }, [])

  useEffect(() => {
    fetchAll()
    return () => {
      fetchControllerRef.current?.abort()
    }
  }, [fetchAll])

  const openNewEntry = (type = 'credit', custId = '') => {
    setModalType(type)
    setModalCustomerId(custId ? String(custId) : '')
    setModalOpen(true)
  }

  return (
    <div className="min-h-screen flex bg-[var(--bg-main)] text-[var(--text-main)]">
      <Navbar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        health={health}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopHeader
          activeTab={activeTab}
          onQuickTransaction={() => openNewEntry('credit')}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />

        {/* Mobile Tab Strip for quick 1-tap switching */}
        <div className="lg:hidden border-b border-[var(--border-color)] bg-[var(--bg-card)] px-4 py-2 flex flex-wrap gap-1.5">
          {[
            { id: 'dashboard', label: 'Dashboard' },
            { id: 'customers', label: 'Customers' },
            { id: 'transactions', label: 'Ledger' },
            { id: 'ai', label: 'AI Studio' },
            { id: 'ml', label: 'ML Insights' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors ${
                activeTab === tab.id
                  ? 'btn-primary'
                  : 'bg-[var(--bg-main)] text-[var(--text-secondary)] border border-[var(--border-color)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <main className="mx-auto w-full max-w-7xl px-4 sm:px-6 py-6 space-y-6">
          {backendError && (
            <div
              role="alert"
              className="animate-tab-enter rounded-xl px-4 py-3 text-xs flex items-center gap-2 border"
              style={{
                backgroundColor: 'var(--danger-bg)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger-text)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{backendError}</span>
            </div>
          )}

          <div key={activeTab} className="animate-tab-enter">
            {activeTab === 'dashboard' && (
              <DashboardView
                summary={summary}
                onNavigate={setActiveTab}
                onSelectCustomer={(c) => {
                  setSelectedCustomer(c)
                  setActiveTab('customers')
                }}
                onOpenNewEntry={(t) => openNewEntry(t)}
              />
            )}

            {activeTab === 'customers' && (
              <CustomersView
                customers={customers}
                selectedCustomer={selectedCustomer}
                onSelectCustomer={setSelectedCustomer}
                onRefresh={fetchAll}
                onOpenNewEntryForCustomer={(id, type) => openNewEntry(type, id)}
              />
            )}

            {activeTab === 'transactions' && (
              <TransactionsView
                transactions={transactions}
                customers={customers}
                onRefresh={fetchAll}
                onOpenNewEntry={(t) => openNewEntry(t)}
              />
            )}

            {activeTab === 'ai' && (
              <AIHubView customers={customers} health={health} onRefresh={fetchAll} />
            )}

            {activeTab === 'ml' && <MLAnalyticsView />}
          </div>
        </main>
      </div>

      <TransactionModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        customers={customers}
        initialType={modalType}
        initialCustomerId={modalCustomerId}
        onSuccess={fetchAll}
        onCustomerCreated={fetchAll}
      />
    </div>
  )
}
