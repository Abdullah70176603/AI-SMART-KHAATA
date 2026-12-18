import React, { useEffect, useState, useCallback } from 'react'
import api from './api/client'
import Navbar from './components/Navbar'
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
    } catch (err) {
      setBackendError('Unable to reach backend API on port 8000. Start FastAPI server to continue.')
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
    <div className="min-h-screen pb-14">
      <Navbar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onQuickTransaction={() => openNewEntry('credit')}
        health={health}
      />

      <main className="mx-auto max-w-7xl px-4 pt-6 space-y-6">
        {backendError && (
          <div className="rounded-xl bg-[#dc2626]/20 border border-[#dc2626] px-4 py-3 text-xs text-red-100">
            {backendError}
          </div>
        )}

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
      </main>

      <TransactionModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        customers={customers}
        initialType={modalType}
        initialCustomerId={modalCustomerId}
        onSuccess={fetchAll}
      />
    </div>
  )
}
