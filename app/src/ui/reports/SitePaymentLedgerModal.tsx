import { useEffect, useState, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { getClients } from '../../db/clientsDb'
import type { ClientWithGstins } from '../../db/types'
import EditPaymentModal from './EditPaymentModal'
import {
  getSitePaymentsLedger,
  deletePayment,
  type SitePaymentsLedgerResult,
  type SitePaymentRecord,
  type SiteFinancialSummary,
} from '../../db/paymentsDb'

interface Props {
  initialClientId?: number
  initialProjectId?: number
  onClose: () => void
  onRecordPayment?: (clientId?: number) => void
}

function fmt(n?: number | null): string {
  const val = typeof n === 'number' && !isNaN(n) ? n : 0
  return new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(val)
}

function formatDateDisplay(dateStr: string): string {
  if (!dateStr) return '—'
  try {
    const parts = dateStr.split('-')
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10)
      const month = parseInt(parts[1], 10) - 1
      const day = parseInt(parts[2], 10)
      const d = new Date(year, month, day)
      return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    }
    const d = new Date(dateStr)
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  } catch {
    return dateStr
  }
}

function formatPaymentMode(mode?: string | null): string {
  if (!mode) return 'Payment'
  switch (mode) {
    case 'neft_rtgs': return 'NEFT / RTGS'
    case 'bank_transfer': return 'Bank Transfer'
    case 'cheque': return 'Cheque'
    case 'upi': return 'UPI'
    case 'cash': return 'Cash'
    case 'other': return 'Other'
    default: return mode.charAt(0).toUpperCase() + mode.slice(1).replace(/_/g, ' ')
  }
}

export default function SitePaymentLedgerModal({
  initialClientId,
  initialProjectId,
  onClose,
  onRecordPayment,
}: Props) {
  const [clients, setClients] = useState<ClientWithGstins[]>([])
  const [selectedClientId, setSelectedClientId] = useState<number | null>(initialClientId ?? null)
  const [selectedSiteKey, setSelectedSiteKey] = useState<string>(
    initialProjectId !== undefined ? String(initialProjectId) : 'all'
  )
  const [ledgerData, setLedgerData] = useState<SitePaymentsLedgerResult | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [search, setSearch] = useState<string>('')
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc')
  const [copiedWhatsApp, setCopiedWhatsApp] = useState<boolean>(false)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [editingPayment, setEditingPayment] = useState<SitePaymentRecord | null>(null)

  // Load clients list
  useEffect(() => {
    getClients().then(cList => {
      const active = cList.filter(c => c.is_active)
      setClients(active)
      if (!selectedClientId && active.length > 0) {
        setSelectedClientId(active[0].id)
      }
    }).catch(err => {
      console.error('Failed to load clients:', err)
    })
  }, [])

  // Load site payments ledger data when selectedClientId changes
  const loadLedger = useCallback(async (clientId: number) => {
    setLoading(true)
    try {
      const data = await getSitePaymentsLedger(clientId)
      setLedgerData(data)
    } catch (err) {
      console.error('Failed to load site payment ledger:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (selectedClientId) {
      loadLedger(selectedClientId)
    }
  }, [selectedClientId, loadLedger])

  const selectedClient = useMemo(() => {
    return clients.find(c => c.id === selectedClientId)
  }, [clients, selectedClientId])

  // Available sites for the selected client
  const siteSummaries = useMemo<SiteFinancialSummary[]>(() => {
    return ledgerData?.siteSummaries ?? []
  }, [ledgerData])

  // When switching clients, reset selected site to 'all' if current site does not exist for new client
  useEffect(() => {
    if (selectedSiteKey !== 'all') {
      const exists = siteSummaries.some(s => String(s.projectId) === selectedSiteKey)
      if (!exists && siteSummaries.length > 0) {
        setSelectedSiteKey('all')
      }
    }
  }, [siteSummaries, selectedSiteKey])

  // Active site summary card
  const activeSummary = useMemo<SiteFinancialSummary | null>(() => {
    if (!siteSummaries || siteSummaries.length === 0) return null
    return siteSummaries.find(s => String(s.projectId) === selectedSiteKey) ?? siteSummaries[0]
  }, [siteSummaries, selectedSiteKey])

  // Filter and sort payments
  const filteredPayments = useMemo<SitePaymentRecord[]>(() => {
    if (!ledgerData) return []
    let list = ledgerData.payments

    // Filter by site if not 'all'
    if (selectedSiteKey === 'unassigned') {
      list = list.filter(p => p.projectIds.includes(null))
    } else if (selectedSiteKey === 'advances') {
      list = list.filter(p => p.unallocatedAdvance > 0.01)
    } else if (selectedSiteKey !== 'all') {
      const targetProjId = Number(selectedSiteKey)
      list = list.filter(p => p.projectIds.includes(targetProjId))
    }

    // Filter by search query (UTR, amount, invoice number, notes, payment mode)
    const q = search.trim().toLowerCase()
    if (q) {
      list = list.filter(p => {
        const amtStr = String(p.amount)
        const dateStr = formatDateDisplay(p.paymentDate).toLowerCase()
        const refStr = (p.referenceNumber ?? '').toLowerCase()
        const notesStr = (p.notes ?? '').toLowerCase()
        const modeStr = (p.paymentMode ?? '').toLowerCase()
        const invMatch = p.allocations.some(a =>
          a.invoiceNumber.toLowerCase().includes(q) ||
          a.projectName.toLowerCase().includes(q) ||
          (a.siteLocation ?? '').toLowerCase().includes(q)
        )
        return (
          amtStr.includes(q) ||
          dateStr.includes(q) ||
          refStr.includes(q) ||
          notesStr.includes(q) ||
          modeStr.includes(q) ||
          invMatch
        )
      })
    }

    // Sort order
    return [...list].sort((a, b) => {
      const dateA = new Date(a.paymentDate).getTime()
      const dateB = new Date(b.paymentDate).getTime()
      if (dateA === dateB) {
        return sortOrder === 'desc' ? b.id - a.id : a.id - b.id
      }
      return sortOrder === 'desc' ? dateB - dateA : dateA - dateB
    })
  }, [ledgerData, selectedSiteKey, search, sortOrder])

  // Total amount of currently visible filtered payments
  const filteredTotalAmount = useMemo(() => {
    if (selectedSiteKey === 'all' || selectedSiteKey === 'advances') {
      return filteredPayments.reduce((sum, p) => sum + p.amount, 0)
    }
    // If a specific site is selected, calculate amount allocated specifically to this site
    const targetProjId = selectedSiteKey === 'unassigned' ? null : Number(selectedSiteKey)
    return filteredPayments.reduce((sum, p) => {
      const siteAlloc = p.allocations
        .filter(a => a.projectId === targetProjId)
        .reduce((s, a) => s + a.allocatedAmount, 0)
      return sum + (siteAlloc > 0 ? siteAlloc : p.amount)
    }, 0)
  }, [filteredPayments, selectedSiteKey])

  // Count of unallocated advances
  const advancePaymentsCount = useMemo(() => {
    if (!ledgerData) return 0
    return ledgerData.payments.filter(p => p.unallocatedAdvance > 0.01).length
  }, [ledgerData])

  // Handle deleting a payment (for reconciling corrections)
  async function handleDelete(paymentId: number) {
    if (!confirm('Are you sure you want to remove this recorded payment? Allocations will be reversed.')) {
      return
    }
    setDeletingId(paymentId)
    try {
      const res = await deletePayment(paymentId)
      if (res.ok) {
        if (selectedClientId) {
          await loadLedger(selectedClientId)
        }
      } else {
        alert(res.error ?? 'Failed to delete payment.')
      }
    } catch (err: any) {
      alert(err.message ?? 'An error occurred.')
    } finally {
      setDeletingId(null)
    }
  }

  // Format and copy statement to clipboard for WhatsApp sharing
  function handleCopyWhatsApp() {
    if (!selectedClient || !activeSummary) return

    const siteLabel = activeSummary.projectName + (activeSummary.siteLocation ? ` (${activeSummary.siteLocation})` : '')
    const lines: string[] = [
      `*Sri Vaishnav Constructions*`,
      `*Site Payment Ledger / Reconciliation*`,
      `Client: ${selectedClient.name}`,
      `Site: ${siteLabel}`,
      `Generated: ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`,
      ``,
      `*Financial Summary:*`,
      `• Total Billed: ₹${fmt(activeSummary.totalBilled)}`,
      `• Total Received: ₹${fmt(activeSummary.totalReceived)}`,
      `• Balance Outstanding: ₹${fmt(activeSummary.balanceOutstanding)}`,
      ``,
      `*Payments Recorded (${filteredPayments.length}):*`,
    ]

    filteredPayments.forEach((p, idx) => {
      const modeStr = formatPaymentMode(p.paymentMode)
      const refStr = p.referenceNumber ? ` | Ref: ${p.referenceNumber}` : ''
      const invs = p.allocations.map(a => `${a.invoiceNumber} (₹${fmt(a.allocatedAmount)})`).join(', ')
      lines.push(`${idx + 1}. *${formatDateDisplay(p.paymentDate)}* — *₹${fmt(p.amount)}* (${modeStr}${refStr})`)
      if (invs) {
        lines.push(`   Cleared: ${invs}`)
      }
      if (p.notes) {
        lines.push(`   Note: ${p.notes}`)
      }
    })

    navigator.clipboard.writeText(lines.join('\n'))
    setCopiedWhatsApp(true)
    setTimeout(() => setCopiedWhatsApp(false), 3000)
  }

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(30, 20, 10, 0.65)',
        backdropFilter: 'blur(3px)',
        zIndex: 10000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '12px 10px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: 'var(--color-surface, #FAF8F3)',
          borderRadius: 18,
          maxWidth: 760,
          width: '100%',
          maxHeight: '94dvh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 12px 40px rgba(43,31,21,0.3)',
          border: '1px solid var(--color-border, #D9D3C5)',
          overflow: 'hidden',
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* ─── Apple HIG Header ─── */}
        <div
          style={{
            padding: '16px 18px',
            borderBottom: '1px solid var(--color-border, #D9D3C5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--color-primary, #3B2A1F)',
            color: '#fff',
            flexShrink: 0,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div
                style={{
                  width: '28px',
                  height: '28px',
                  borderRadius: '8px',
                  background: 'rgba(200, 169, 106, 0.25)',
                  color: 'var(--color-accent, #C8A96A)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="16" y1="13" x2="8" y2="13" />
                  <line x1="16" y1="17" x2="8" y2="17" />
                  <polyline points="10 9 9 9 8 9" />
                </svg>
              </div>
              <h2
                style={{
                  margin: 0,
                  fontSize: 18,
                  fontWeight: 700,
                  fontFamily: 'Playfair Display, serif',
                  letterSpacing: '0.2px',
                }}
              >
                Site Payment Ledger
              </h2>
            </div>
            <p
              style={{
                margin: '2px 0 0 36px',
                fontSize: 12,
                color: 'var(--color-text-faint, #A89B8C)',
                fontFamily: 'Work Sans, sans-serif',
              }}
            >
              Reconcile recorded receipts against client statement
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              background: 'rgba(255,255,255,0.15)',
              border: 'none',
              borderRadius: '50%',
              width: 32,
              height: 32,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 16,
              transition: 'background 120ms ease',
            }}
          >
            ✕
          </button>
        </div>

        {/* ─── Client Selector & Site Filter Bar ─── */}
        <div
          style={{
            padding: '12px 18px',
            background: 'var(--color-surface-offset, #F5F1E8)',
            borderBottom: '1px solid var(--color-border, #D9D3C5)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            flexShrink: 0,
          }}
        >
          {/* Client picker */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--color-text-muted, #7A6A58)',
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
                fontFamily: 'Work Sans, sans-serif',
              }}
            >
              Client:
            </span>
            <select
              value={selectedClientId ?? ''}
              onChange={e => setSelectedClientId(Number(e.target.value))}
              style={{
                flex: '1 1 200px',
                padding: '7px 12px',
                borderRadius: 9,
                border: '1px solid var(--color-border, #D9D3C5)',
                background: '#fff',
                fontSize: 14,
                fontWeight: 600,
                color: 'var(--color-primary, #3B2A1F)',
                fontFamily: 'Work Sans, sans-serif',
                outline: 'none',
              }}
            >
              {clients.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            {onRecordPayment && (
              <button
                type="button"
                onClick={() => onRecordPayment(selectedClientId ?? undefined)}
                style={{
                  padding: '7px 14px',
                  borderRadius: 9,
                  background: 'var(--color-primary, #3B2A1F)',
                  color: 'var(--color-accent, #C8A96A)',
                  fontSize: 13,
                  fontWeight: 600,
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  boxShadow: '0 1px 3px rgba(59,42,31,0.15)',
                  fontFamily: 'Work Sans, sans-serif',
                  whiteSpace: 'nowrap',
                }}
              >
                <span>+</span> Record Receipt
              </button>
            )}
          </div>

          {/* Site Filter Pills */}
          <div
            style={{
              display: 'flex',
              gap: 8,
              overflowX: 'auto',
              paddingBottom: 2,
              WebkitOverflowScrolling: 'touch',
            }}
          >
            {siteSummaries.map(site => {
              const key = String(site.projectId)
              const isSelected = selectedSiteKey === key
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedSiteKey(key)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 20,
                    fontSize: 12,
                    fontWeight: isSelected ? 700 : 500,
                    background: isSelected ? 'var(--color-primary, #3B2A1F)' : '#fff',
                    color: isSelected ? 'var(--color-accent, #C8A96A)' : 'var(--color-text, #3B2A1F)',
                    border: isSelected
                      ? '1px solid var(--color-primary, #3B2A1F)'
                      : '1px solid var(--color-border, #D9D3C5)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    transition: 'all 120ms ease',
                    boxShadow: isSelected ? '0 2px 6px rgba(59,42,31,0.2)' : 'none',
                    fontFamily: 'Work Sans, sans-serif',
                  }}
                >
                  <span>{site.projectName}</span>
                  {site.paymentCount > 0 && (
                    <span
                      style={{
                        padding: '1px 6px',
                        borderRadius: 10,
                        fontSize: 10,
                        fontWeight: 700,
                        background: isSelected ? 'rgba(200,169,106,0.25)' : 'var(--color-surface-offset, #F5F1E8)',
                        color: isSelected ? '#fff' : 'var(--color-text-muted, #7A6A58)',
                      }}
                    >
                      {site.paymentCount}
                    </span>
                  )}
                </button>
              )
            })}

            {advancePaymentsCount > 0 && (
              <button
                type="button"
                onClick={() => setSelectedSiteKey('advances')}
                style={{
                  padding: '6px 12px',
                  borderRadius: 20,
                  fontSize: 12,
                  fontWeight: selectedSiteKey === 'advances' ? 700 : 500,
                  background: selectedSiteKey === 'advances' ? 'var(--color-primary, #3B2A1F)' : '#fff',
                  color: selectedSiteKey === 'advances' ? 'var(--color-accent, #C8A96A)' : '#8C6527',
                  border: selectedSiteKey === 'advances'
                    ? '1px solid var(--color-primary, #3B2A1F)'
                    : '1px dashed #C8A96A',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontFamily: 'Work Sans, sans-serif',
                }}
              >
                <span>⚡ Advances ({advancePaymentsCount})</span>
              </button>
            )}
          </div>
        </div>

        {/* ─── Scrollable Body ─── */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {loading ? (
            <div style={{ textAlign: 'center', padding: '50px 0', color: 'var(--color-text-muted)' }}>
              <div
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '50%',
                  border: '3px solid rgba(59,42,31,0.15)',
                  borderTopColor: 'var(--color-primary, #3B2A1F)',
                  animation: 'spin 1s linear infinite',
                  margin: '0 auto 12px',
                }}
              />
              <p style={{ fontSize: 14, fontWeight: 500 }}>Loading recorded payments…</p>
            </div>
          ) : (
            <>
              {/* Site KPI Snapshot Card */}
              {activeSummary && (
                <div
                  style={{
                    background: '#fff',
                    borderRadius: 14,
                    padding: '14px 16px',
                    border: '1px solid var(--color-border, #D9D3C5)',
                    boxShadow: '0 2px 8px rgba(59,42,31,0.04)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                    <div>
                      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-primary, #3B2A1F)', fontFamily: 'Playfair Display, serif' }}>
                        {activeSummary.projectName}
                      </div>
                      {activeSummary.siteLocation && (
                        <div style={{ fontSize: 12, color: 'var(--color-accent, #C8A96A)', fontWeight: 500, marginTop: 2 }}>
                          📍 {activeSummary.siteLocation}
                        </div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: 'rgba(59,42,31,0.06)',
                          color: 'var(--color-text-muted, #7A6A58)',
                        }}
                      >
                        {filteredPayments.length} payment{filteredPayments.length !== 1 ? 's' : ''}
                      </span>
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: 8,
                      background: 'var(--color-surface-offset, #F5F1E8)',
                      borderRadius: 10,
                      padding: '10px 12px',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--color-text-muted, #7A6A58)', fontWeight: 600, textTransform: 'uppercase' }}>
                        Total Billed
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-text, #3B2A1F)', marginTop: 2 }}>
                        ₹{fmt(activeSummary.totalBilled)}
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 11, color: 'var(--color-success, #5A7A2E)', fontWeight: 600, textTransform: 'uppercase' }}>
                        Total Received
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-success, #5A7A2E)', marginTop: 2 }}>
                        ₹{fmt(activeSummary.totalReceived)}
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 11, color: '#8C4A32', fontWeight: 600, textTransform: 'uppercase' }}>
                        Balance Due
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: activeSummary.balanceOutstanding > 0 ? '#8C4A32' : 'var(--color-success, #5A7A2E)', marginTop: 2 }}>
                        ₹{fmt(activeSummary.balanceOutstanding)}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Search Bar & Order Toggle */}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <div style={{ position: 'relative', flex: 1 }}>
                  <svg
                    style={{
                      position: 'absolute',
                      left: 12,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: 'var(--color-text-muted, #7A6A58)',
                      pointerEvents: 'none',
                    }}
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                  <input
                    type="search"
                    placeholder="Search UTR / Cheque, Amount, Invoice…"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '9px 12px 9px 34px',
                      borderRadius: 10,
                      border: '1px solid var(--color-border, #D9D3C5)',
                      background: '#fff',
                      fontSize: 13,
                      fontFamily: 'Work Sans, sans-serif',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                {/* Sort Order Button */}
                <button
                  type="button"
                  onClick={() => setSortOrder(o => (o === 'desc' ? 'asc' : 'desc'))}
                  title={sortOrder === 'desc' ? 'Newest first (Tap for oldest first)' : 'Oldest first (Tap for newest first)'}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 10,
                    border: '1px solid var(--color-border, #D9D3C5)',
                    background: '#fff',
                    color: 'var(--color-text, #3B2A1F)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    whiteSpace: 'nowrap',
                    fontFamily: 'Work Sans, sans-serif',
                  }}
                >
                  <span>{sortOrder === 'desc' ? '↓ Newest' : '↑ Oldest'}</span>
                </button>
              </div>

              {/* Transactions Section Header */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 4px' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-muted, #7A6A58)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                  Recorded Receipts ({filteredPayments.length})
                </span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-primary, #3B2A1F)' }}>
                  Total: ₹{fmt(filteredTotalAmount)}
                </span>
              </div>

              {/* Payment Records List */}
              {filteredPayments.length === 0 ? (
                <div
                  style={{
                    textAlign: 'center',
                    padding: '40px 16px',
                    background: '#fff',
                    borderRadius: 14,
                    border: '1px dashed var(--color-border, #D9D3C5)',
                  }}
                >
                  <div
                    style={{
                      width: '48px',
                      height: '48px',
                      borderRadius: '50%',
                      background: 'var(--color-surface-offset, #F5F1E8)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      margin: '0 auto 12px',
                      fontSize: 22,
                    }}
                  >
                    🔍
                  </div>
                  <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-primary, #3B2A1F)', margin: 0 }}>
                    {search ? `No payments matching "${search}"` : 'No payments recorded for this site yet.'}
                  </p>
                  <p style={{ fontSize: 13, color: 'var(--color-text-muted, #7A6A58)', marginTop: 6 }}>
                    {search
                      ? 'Try searching with an amount, UTR number, or invoice reference.'
                      : 'When the client makes a payment against this site, record it to reconcile.'}
                  </p>
                  {!search && onRecordPayment && (
                    <button
                      type="button"
                      onClick={() => onRecordPayment(selectedClientId ?? undefined)}
                      style={{
                        marginTop: 12,
                        padding: '8px 16px',
                        borderRadius: 8,
                        background: 'var(--color-primary, #3B2A1F)',
                        color: 'var(--color-accent, #C8A96A)',
                        fontSize: 13,
                        fontWeight: 600,
                        border: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      + Record Payment for {selectedClient?.name ?? 'Client'}
                    </button>
                  )}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {filteredPayments.map(p => {
                    const isDeleting = deletingId === p.id
                    const modeLabel = formatPaymentMode(p.paymentMode)

                    // Find allocations relevant to current site view
                    const relevantAllocs = selectedSiteKey === 'all' || selectedSiteKey === 'advances'
                      ? p.allocations
                      : p.allocations.filter(a =>
                        selectedSiteKey === 'unassigned'
                          ? a.projectId === null
                          : a.projectId === Number(selectedSiteKey)
                      )

                    const siteAllocationSum = relevantAllocs.reduce((s, a) => s + a.allocatedAmount, 0)
                    const isPartialSiteMatch = selectedSiteKey !== 'all' && selectedSiteKey !== 'advances' && siteAllocationSum < p.amount

                    return (
                      <div
                        key={p.id}
                        style={{
                          background: '#fff',
                          borderRadius: 14,
                          padding: '14px 16px',
                          border: '1px solid var(--color-border, #D9D3C5)',
                          boxShadow: '0 1px 4px rgba(59,42,31,0.03)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                          opacity: isDeleting ? 0.4 : 1,
                          transition: 'opacity 150ms ease',
                        }}
                      >
                        {/* Top Line: Date, Payment Mode & Amount */}
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-primary, #3B2A1F)' }}>
                                {formatDateDisplay(p.paymentDate)}
                              </span>
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  padding: '2px 8px',
                                  borderRadius: 12,
                                  background: 'rgba(90, 122, 46, 0.12)',
                                  color: 'var(--color-success, #5A7A2E)',
                                }}
                              >
                                {modeLabel}
                              </span>
                            </div>

                            {/* Reference / UTR Number badge */}
                            <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              {p.referenceNumber ? (
                                <span
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 600,
                                    fontFamily: 'monospace',
                                    color: 'var(--color-text, #3B2A1F)',
                                    background: 'var(--color-surface-offset, #F5F1E8)',
                                    padding: '2px 8px',
                                    borderRadius: 6,
                                    border: '1px solid rgba(59,42,31,0.08)',
                                  }}
                                >
                                  Ref: {p.referenceNumber}
                                </span>
                              ) : (
                                <span style={{ fontSize: 11, color: 'var(--color-text-faint, #A89B8C)', fontStyle: 'italic' }}>
                                  No reference number
                                </span>
                              )}

                              {selectedSiteKey === 'all' && p.siteNames.length > 0 && (
                                <span style={{ fontSize: 11, color: 'var(--color-accent, #C8A96A)', fontWeight: 500 }}>
                                  📍 {p.siteNames.join(', ')}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Right Amount Column */}
                          <div style={{ textAlign: 'right', flexShrink: 0 }}>
                            <div
                              style={{
                                fontSize: 17,
                                fontWeight: 700,
                                color: 'var(--color-primary, #3B2A1F)',
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              ₹{fmt(p.amount)}
                            </div>
                            {isPartialSiteMatch && (
                              <div style={{ fontSize: 11, color: 'var(--color-success, #5A7A2E)', fontWeight: 600, marginTop: 2 }}>
                                This site: ₹{fmt(siteAllocationSum)}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Middle Line: Invoice Allocations Breakdown */}
                        {p.allocations.length > 0 && (
                          <div
                            style={{
                              background: 'var(--color-surface-offset, #F5F1E8)',
                              borderRadius: 8,
                              padding: '8px 10px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted, #7A6A58)', textTransform: 'uppercase' }}>
                              Allocated against invoices:
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {p.allocations.map(a => (
                                <span
                                  key={a.allocationId}
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 600,
                                    background: '#fff',
                                    padding: '3px 8px',
                                    borderRadius: 6,
                                    border: '1px solid var(--color-border, #D9D3C5)',
                                    color: 'var(--color-text, #3B2A1F)',
                                  }}
                                >
                                  📄 {a.invoiceNumber}: <strong style={{ color: 'var(--color-success, #5A7A2E)' }}>₹{fmt(a.allocatedAmount)}</strong>
                                  {a.siteLocation && selectedSiteKey === 'all' && (
                                    <span style={{ color: 'var(--color-text-muted, #7A6A58)', fontWeight: 400 }}> ({a.siteLocation})</span>
                                  )}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Unallocated Advance Badge */}
                        {p.unallocatedAdvance > 0.01 && (
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: '#8C6527',
                              background: 'rgba(200, 169, 106, 0.15)',
                              padding: '4px 8px',
                              borderRadius: 6,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              alignSelf: 'flex-start',
                            }}
                          >
                            <span>⚡ Unallocated Advance:</span>
                            <strong>₹{fmt(p.unallocatedAdvance)}</strong>
                          </div>
                        )}

                        {/* Notes (if present) */}
                        {p.notes && (
                          <div style={{ fontSize: 12, color: 'var(--color-text-muted, #7A6A58)', fontStyle: 'italic' }}>
                            💬 {p.notes}
                          </div>
                        )}

                        {/* Card Bottom Actions */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            borderTop: '1px solid rgba(59,42,31,0.06)',
                            paddingTop: 8,
                            marginTop: 2,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => setEditingPayment(p)}
                            style={{
                              background: 'rgba(200, 169, 106, 0.12)',
                              border: '1px solid rgba(200, 169, 106, 0.3)',
                              color: '#8C6527',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 5,
                              padding: '5px 10px',
                              borderRadius: 6,
                              fontFamily: 'Work Sans, sans-serif',
                            }}
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                            </svg>
                            <span>Edit Payment</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDelete(p.id)}
                            disabled={isDeleting}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: 'var(--color-error, #8B2E2E)',
                              fontSize: 12,
                              fontWeight: 500,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '4px 8px',
                              borderRadius: 6,
                              fontFamily: 'Work Sans, sans-serif',
                            }}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            </svg>
                            <span>Remove Entry</span>
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* ─── Footer with WhatsApp Reconciliation Export & Close ─── */}
        <div
          style={{
            padding: '12px 18px calc(12px + env(safe-area-inset-bottom, 0px))',
            borderTop: '1px solid var(--color-border, #D9D3C5)',
            background: 'var(--color-surface, #FAF8F3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={handleCopyWhatsApp}
            disabled={filteredPayments.length === 0}
            style={{
              padding: '9px 16px',
              borderRadius: 10,
              background: '#25D366',
              color: '#fff',
              fontSize: 13,
              fontWeight: 600,
              border: 'none',
              cursor: filteredPayments.length === 0 ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              boxShadow: '0 2px 6px rgba(37,211,102,0.25)',
              opacity: filteredPayments.length === 0 ? 0.5 : 1,
              fontFamily: 'Work Sans, sans-serif',
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2z" />
            </svg>
            <span>{copiedWhatsApp ? 'Copied to Clipboard!' : 'Share Statement'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '9px 20px',
              borderRadius: 10,
              background: 'var(--color-primary, #3B2A1F)',
              color: 'var(--color-bg, #FAF8F3)',
              fontSize: 13,
              fontWeight: 600,
              border: 'none',
              cursor: 'pointer',
              fontFamily: 'Work Sans, sans-serif',
            }}
          >
            Done
          </button>
        </div>
      </div>

      {/* Edit Payment Modal */}
      {editingPayment && (
        <EditPaymentModal
          payment={editingPayment}
          onClose={() => setEditingPayment(null)}
          onSuccess={() => {
            setEditingPayment(null)
            if (selectedClientId) {
              loadLedger(selectedClientId)
            }
          }}
        />
      )}
    </div>,
    document.body
  )
}
