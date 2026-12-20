import React, { useState, useEffect } from 'react'
import api from '../api/client'
import {
  LayoutDashboard,
  Users,
  ReceiptText,
  Sparkles,
  BrainCircuit,
  Plus,
  Sun,
  Moon,
  Monitor,
  Menu,
  X,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react'
import { useTheme } from '../context/ThemeContext'

export const NAV_TABS = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'transactions', label: 'Ledger', icon: ReceiptText },
  { id: 'ai', label: 'AI Studio', icon: Sparkles },
  { id: 'ml', label: 'ML Insights', icon: BrainCircuit },
]

const THEME_OPTIONS = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
]

export default function Navbar({
  activeTab,
  onTabChange,
  health,
  mobileOpen = false,
  onCloseMobile = () => {},
}) {
  const currentTab = NAV_TABS.find((t) => t.id === activeTab) || NAV_TABS[0]
  const [waTesting, setWaTesting] = useState(false)
  const [waTestResult, setWaTestResult] = useState(null)

  const handleTestWhatsApp = async () => {
    if (waTesting) return
    setWaTesting(true)
    try {
      const res = await api.post('/api/whatsapp/test-connection', {}, { timeout: 10000 })
      setWaTestResult(res.data)
    } catch {
      setWaTestResult({ status: 'connection_error', detail: 'Request failed.' })
    } finally {
      setWaTesting(false)
    }
  }

  const effectiveWaStatus = waTestResult?.status || (health ? (health.ultramsg_configured ? 'connected' : 'not_configured') : null)

  const selectTab = (id) => {
    onTabChange(id)
    onCloseMobile()
  }

  const [quotaExhaustedClient, setQuotaExhaustedClient] = useState(() => {
    try {
      return Number(sessionStorage.getItem('aj_openai_stt_cooldown_until') || 0) > Date.now()
    } catch {
      return false
    }
  })

  useEffect(() => {
    const onQuota = (e) => {
      setQuotaExhaustedClient(Boolean(e?.detail?.exhausted))
    }
    window.addEventListener('aj-openai-quota-status', onQuota)
    return () => window.removeEventListener('aj-openai-quota-status', onQuota)
  }, [])

  const effectiveQuotaExhausted =
    Boolean(health?.openai_quota_exhausted || quotaExhaustedClient) && !health?.groq_configured

  return (
    <>
      {/* Desktop Left Sidebar */}
      <aside
        aria-label="Primary Sidebar"
        className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:justify-between border-r border-[var(--border-color)] bg-[var(--bg-card)] px-4 py-6 sticky top-0 h-screen"
      >
        <div className="space-y-6">
          {/* Brand */}
          <div className="flex items-center gap-3 px-2">
            <img
              src="/logo.png"
              alt="AL JANNAT STORE"
              className="h-10 w-10 rounded-full object-cover shadow-sm shrink-0"
            />
            <div>
              <div className="text-sm font-extrabold tracking-tight text-[var(--text-main)]">
                AL JANNAT STORE
              </div>
              <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                Smart Credit &amp; AI Ledger
              </div>
            </div>
          </div>

          {/* Nav Links */}
          <nav className="space-y-1">
            <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Management
            </div>
            {NAV_TABS.map((tab) => {
              const Icon = tab.icon
              const active = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => selectTab(tab.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-[var(--bg-panel)] text-[var(--accent-primary)] border border-[var(--accent-primary)]/30 shadow-xs'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)] border border-transparent'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </nav>
        </div>

        {/* Bottom System Readiness */}
        <div className="saas-panel p-3.5 space-y-2 text-[11px]">
          <div className="font-bold text-[var(--text-main)]">System Connections</div>
          <div className="flex items-center justify-between text-[var(--text-secondary)]">
            <span>OpenAI AI/STT</span>
            {!health ? (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
                Checking...
              </span>
            ) : effectiveQuotaExhausted ? (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--warn-text)]" title="OpenAI credits exhausted — using browser speech fallback">
                <AlertTriangle className="w-3.5 h-3.5" /> Quota Exhausted
              </span>
            ) : health.openai_configured || health.groq_configured ? (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--success-text)]">
                <CheckCircle2 className="w-3.5 h-3.5" /> Active
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--warn-text)]">
                <AlertTriangle className="w-3.5 h-3.5" /> Key Needed
              </span>
            )}
          </div>
          <div className="flex items-center justify-between text-[var(--text-secondary)]">
            <span>WhatsApp</span>
            {!effectiveWaStatus ? (
              <span className="font-semibold text-[var(--text-secondary)]">Checking...</span>
            ) : effectiveWaStatus === 'connected' ? (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--success-text)]">
                <CheckCircle2 className="w-3.5 h-3.5" /> Connected
              </span>
            ) : effectiveWaStatus === 'connection_error' ? (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--danger-text)]">
                <AlertTriangle className="w-3.5 h-3.5" /> Connection Error
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--warn-text)]">
                <AlertTriangle className="w-3.5 h-3.5" /> Not Configured
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={waTesting}
            onClick={handleTestWhatsApp}
            className="w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-main)] hover:bg-[var(--bg-hover)] py-1.5 text-[10px] font-semibold text-[var(--text-main)] transition disabled:opacity-50"
          >
            {waTesting ? 'Testing WhatsApp...' : 'Test WhatsApp Connection'}
          </button>
          {waTestResult?.detail && (
            <p className="text-[10px] text-[var(--text-secondary)] truncate" title={waTestResult.detail}>
              {waTestResult.detail}
            </p>
          )}
          <div className="pt-1 border-t border-[var(--border-color)] text-[10px] text-[var(--text-secondary)]">
            Currency: PKR (Rs.) • Asia/Karachi
          </div>
        </div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <aside className="animate-drawer-slide relative z-10 w-64 max-w-[80vw] bg-[var(--bg-card)] border-r border-[var(--border-color)] p-4 flex flex-col justify-between">
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-sm text-[var(--text-main)]">
                  AL JANNAT STORE
                </span>
                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label="Close navigation menu"
                  className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <nav className="space-y-1">
                {NAV_TABS.map((tab) => {
                  const Icon = tab.icon
                  const active = activeTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => selectTab(tab.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                        active
                          ? 'bg-[var(--bg-panel)] text-[var(--accent-primary)] border border-[var(--accent-primary)]/30'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{tab.label}</span>
                    </button>
                  )
                })}
              </nav>
            </div>
          </aside>
        </div>
      )}

      {/* Top Sticky Header (Rendered inside main column via TopBar export below) */}
    </>
  )
}

export function TopHeader({ activeTab, onQuickTransaction, onOpenMobileMenu }) {
  const { themePreference, setThemePreference } = useTheme()
  const currentTab = NAV_TABS.find((t) => t.id === activeTab) || NAV_TABS[0]

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-color)] bg-[var(--bg-card)]/90 backdrop-blur-md">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden p-2 rounded-xl border border-[var(--border-color)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
          >
            <Menu className="w-4 h-4" />
          </button>
          <div>
            <h2 className="text-sm sm:text-base font-extrabold text-[var(--text-main)] leading-tight">
              {currentTab.label}
            </h2>
            <p className="text-[11px] text-[var(--text-secondary)] hidden sm:block">
              AL JANNAT Store • Smart Credit Management (PKR)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {/* Theme Switcher: Light / Dark / System */}
          <div
            role="group"
            aria-label="Theme preference"
            className="inline-flex items-center rounded-full border border-[var(--border-color)] bg-[var(--bg-main)] p-0.5"
          >
            {THEME_OPTIONS.map((opt) => {
              const Icon = opt.icon
              const selected = themePreference === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setThemePreference(opt.id)}
                  aria-pressed={selected}
                  title={`Switch to ${opt.label} theme`}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                    selected
                      ? 'bg-[var(--bg-card)] text-[var(--accent-primary)] shadow-xs border border-[var(--border-color)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{opt.label}</span>
                </button>
              )
            })}
          </div>

          <button
            type="button"
            onClick={onQuickTransaction}
            className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>New Entry</span>
          </button>
        </div>
      </div>
    </header>
  )
}
