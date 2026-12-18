import React from 'react'
import {
  LayoutDashboard,
  Users,
  ReceiptText,
  Sparkles,
  MessageSquare,
  BrainCircuit,
  Star,
  Plus,
} from 'lucide-react'

const TABS = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'transactions', label: 'Ledger', icon: ReceiptText },
  { id: 'ai', label: 'AI Studio', icon: Sparkles },
  { id: 'whatsapp', label: 'WhatsApp', icon: MessageSquare },
  { id: 'ml', label: 'ML Insights', icon: BrainCircuit },
]

export default function Navbar({ activeTab, onTabChange, onQuickTransaction, health }) {
  return (
    <header className="sticky top-3 z-40 mx-auto max-w-7xl px-4">
      <div className="glass-pill-nav rounded-full px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-full bg-gradient-to-br from-[#b91c1c] to-[#7b1110] border border-amber-400/40 flex items-center justify-center shadow-lg">
            <span className="font-display-heading text-sm text-white">AJ</span>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-display-heading text-sm sm:text-base text-white tracking-wider">
                AL JANNAT STORE
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-400/30 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                4.9 <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
              </span>
            </div>
            <p className="text-[11px] text-stone-400 hidden sm:block">
              Smart Udhaar &amp; AI Credit Ledger • PKR • Asia/Karachi
            </p>
          </div>
        </div>

        {/* Center Navigation Pills */}
        <nav className="flex flex-wrap items-center justify-center gap-1 py-0.5">
          {TABS.map((tab) => {
            const Icon = tab.icon
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                onClick={() => onTabChange(tab.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap ${
                  active
                    ? 'bg-gradient-to-r from-[#b91c1c] to-[#7b1110] text-white shadow-md border border-amber-400/30'
                    : 'text-stone-300 hover:text-white hover:bg-white/5 bg-[#0f0b0a]/50'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </nav>

        {/* Right CTA */}
        <div className="flex items-center gap-2">
          {!health?.ultramsg_configured && (
            <span className="hidden lg:inline-flex items-center rounded-full bg-[#dc2626]/20 border border-[#dc2626]/50 px-2.5 py-1 text-[11px] font-medium text-red-200">
              UltraMsg Setup Needed
            </span>
          )}
          <button
            onClick={onQuickTransaction}
            className="inline-flex items-center gap-1.5 rounded-full bg-white text-[#0f0b0a] hover:bg-amber-50 px-4 py-2 text-xs font-bold shadow-lg transition"
          >
            <Plus className="w-4 h-4 text-[#b91c1c]" />
            <span>New Entry</span>
          </button>
        </div>
      </div>
    </header>
  )
}
