import React, { useEffect, useState, useCallback } from 'react'
import { AlertCircle } from 'lucide-react'
import api from './api/client'
import Navbar, { TopHeader } from './components/Navbar'
import DashboardView from './components/DashboardView'
import CustomersView from './components/CustomersView'
import TransactionsView from './components/TransactionsView'
import AIHubView from './components/AIHubView'
import WhatsAppView from './components/WhatsAppView'
import MLAnalyticsView from './components/MLAnalyticsView'
import TransactionModal from './components/TransactionModal'

export default function App() {
  const [activeTab, setActiveTab] = useState('dashboard')
  const [health, setHealth] = useState(null)
  const [summary, setSummary] = useState(null)
  const [customers, setCustomers] = useState([])
  const [transactions, setTransactions] = useState([])
  const [selectedCustomer, setSelectedCustomer] = useState(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [modalType, setModalType] = useState('credit')
  const [modalCustomerId, setModalCustomerId] = useState('')
  const [backendError, setBackendError] = useState('')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const fetchAll = useCallback(async () => {
    try {
      setBackendError('')
      const [hRes, sRes, cRes, tRes] = await Promise.all([
        api.get('/api/health'),
        api.get('/api/dashboard/summary'),
        api.get('/api/customers'),
        api.get('/api/transactions?limit=150'),
      ])
      setHealth(hRes.data)
      setSummary(sRes.data)
      setCustomers(cRes.data)
      setTransactions(tRes.data)
      setSelectedCustomer((prev) => {
        if (!prev) return null
        return cRes.data.find((c) => c.id === prev.id) || null
      })
    } catch {
      setBackendError('Unable to reach backend API. Ensure Node.js backend is running.')
    }
  }, [])

  useEffect(() => {
    fetchAll()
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
            { id: 'whatsapp', label: 'WhatsApp' },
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

            {activeTab === 'whatsapp' && <WhatsAppView onRefreshGlobal={fetchAll} />}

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
