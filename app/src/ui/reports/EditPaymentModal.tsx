import { useState, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { updatePayment, type SitePaymentRecord } from '../../db/paymentsDb'

interface Props {
  payment: SitePaymentRecord
  onClose: () => void
  onSuccess: () => void
}

function fmt(n?: number | null): string {
  const val = typeof n === 'number' && !isNaN(n) ? n : 0
  return new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(val)
}

const PAYMENT_MODES = [
  { value: '', label: 'Select mode (Optional)' },
  { value: 'neft_rtgs', label: '🏦 NEFT / RTGS / IMPS' },
  { value: 'bank_transfer', label: '🏛️ Bank Direct Transfer' },
  { value: 'cheque', label: '📝 Cheque' },
  { value: 'upi', label: '⚡ UPI / Online' },
  { value: 'cash', label: '💵 Cash' },
  { value: 'other', label: '📋 Other' },
]

export default function EditPaymentModal({ payment, onClose, onSuccess }: Props) {
  const [paymentDate, setPaymentDate] = useState<string>(payment.paymentDate)
  const [amount, setAmount] = useState<string>(String(payment.amount))
  const [paymentMode, setPaymentMode] = useState<string>(payment.paymentMode ?? '')
  const [referenceNumber, setReferenceNumber] = useState<string>(payment.referenceNumber ?? '')
  const [notes, setNotes] = useState<string>(payment.notes ?? '')

  // Allocations state
  const [allocations, setAllocations] = useState<
    {
      allocationId: number
      invoiceId: number
      invoiceNumber: string
      invoiceDate: string
      allocatedAmount: number
      projectName: string
      siteLocation: string | null
    }[]
  >(
    payment.allocations.map(a => ({
      allocationId: a.allocationId,
      invoiceId: a.invoiceId,
      invoiceNumber: a.invoiceNumber,
      invoiceDate: a.invoiceDate,
      allocatedAmount: a.allocatedAmount,
      projectName: a.projectName,
      siteLocation: a.siteLocation,
    }))
  )

  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const parsedAmount = parseFloat(amount) || 0
  const totalAllocated = useMemo(() => {
    return allocations.reduce((sum, a) => sum + (Number(a.allocatedAmount) || 0), 0)
  }, [allocations])

  const isOverAllocated = Math.round(totalAllocated * 100) > Math.round(parsedAmount * 100)
  const unallocatedAdvance = isOverAllocated
    ? 0
    : Math.max(0, Math.round((parsedAmount - totalAllocated) * 100) / 100)

  function handleAllocationChange(allocationId: number, valStr: string) {
    const val = parseFloat(valStr) || 0
    setAllocations(prev =>
      prev.map(a => (a.allocationId === allocationId ? { ...a, allocatedAmount: val } : a))
    )
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()

    if (!paymentDate) {
      setErrorMsg('Please enter a valid payment date.')
      return
    }

    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setErrorMsg('Please enter a valid payment amount greater than 0.')
      return
    }

    if (isOverAllocated) {
      setErrorMsg(
        `Total invoice allocations (₹${fmt(totalAllocated)}) cannot exceed the payment amount (₹${fmt(parsedAmount)}).`
      )
      return
    }

    setSubmitting(true)
    setErrorMsg('')

    try {
      const res = await updatePayment({
        paymentId: payment.id,
        paymentDate,
        amount: parsedAmount,
        paymentMode: paymentMode || null,
        referenceNumber: referenceNumber.trim() || null,
        notes: notes.trim() || null,
        allocations: allocations.map(a => ({
          allocationId: a.allocationId,
          invoiceId: a.invoiceId,
          allocatedAmount: a.allocatedAmount,
        })),
      })

      if (!res.ok) {
        setErrorMsg(res.error ?? 'Failed to update payment.')
        setSubmitting(false)
        return
      }

      onSuccess()
    } catch (err: any) {
      setErrorMsg(err.message ?? 'An unexpected error occurred.')
      setSubmitting(false)
    }
  }

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(30, 20, 10, 0.7)',
        backdropFilter: 'blur(4px)',
        zIndex: 11000,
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
          maxWidth: 580,
          width: '100%',
          maxHeight: '92dvh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 16px 48px rgba(43,31,21,0.35)',
          border: '1px solid var(--color-border, #D9D3C5)',
          overflow: 'hidden',
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
                  fontSize: 14,
                }}
              >
                ✏️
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
                Edit Payment Receipt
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
              {payment.clientName} • Receipt #{payment.id}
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
            }}
          >
            ✕
          </button>
        </div>

        {/* Scrollable Form */}
        <form
          onSubmit={handleSubmit}
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {errorMsg && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 10,
                background: '#FDF0F0',
                border: '1px solid rgba(139, 46, 46, 0.25)',
                color: 'var(--color-error, #8B2E2E)',
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              ⚠️ {errorMsg}
            </div>
          )}

          {/* Amount & Date in 2 columns */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--color-text-muted, #7A6A58)',
                  marginBottom: 6,
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  fontFamily: 'Work Sans, sans-serif',
                }}
              >
                Amount (₹) *
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={e => setAmount(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--color-border, #D9D3C5)',
                  background: '#fff',
                  fontSize: 15,
                  fontWeight: 700,
                  color: 'var(--color-primary, #3B2A1F)',
                  fontFamily: 'Work Sans, sans-serif',
                  boxSizing: 'border-box',
                  outline: 'none',
                }}
              />
            </div>

            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--color-text-muted, #7A6A58)',
                  marginBottom: 6,
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  fontFamily: 'Work Sans, sans-serif',
                }}
              >
                Payment Date *
              </label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={e => setPaymentDate(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--color-border, #D9D3C5)',
                  background: '#fff',
                  fontSize: 14,
                  fontWeight: 600,
                  color: 'var(--color-text, #3B2A1F)',
                  fontFamily: 'Work Sans, sans-serif',
                  boxSizing: 'border-box',
                  outline: 'none',
                }}
              />
            </div>
          </div>

          {/* Payment Mode & Reference Number */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--color-text-muted, #7A6A58)',
                  marginBottom: 6,
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  fontFamily: 'Work Sans, sans-serif',
                }}
              >
                Payment Mode
              </label>
              <select
                value={paymentMode}
                onChange={e => setPaymentMode(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--color-border, #D9D3C5)',
                  background: '#fff',
                  fontSize: 13,
                  fontWeight: 500,
                  color: 'var(--color-text, #3B2A1F)',
                  fontFamily: 'Work Sans, sans-serif',
                  boxSizing: 'border-box',
                  outline: 'none',
                }}
              >
                {PAYMENT_MODES.map(m => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--color-text-muted, #7A6A58)',
                  marginBottom: 6,
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  fontFamily: 'Work Sans, sans-serif',
                }}
              >
                Reference / UTR #
              </label>
              <input
                type="text"
                placeholder="e.g. AXIS002938491 / Cheque #"
                value={referenceNumber}
                onChange={e => setReferenceNumber(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--color-border, #D9D3C5)',
                  background: '#fff',
                  fontSize: 13,
                  fontFamily: 'monospace',
                  color: 'var(--color-text, #3B2A1F)',
                  boxSizing: 'border-box',
                  outline: 'none',
                }}
              />
            </div>
          </div>

          {/* Invoice Allocations Section */}
          {allocations.length > 0 && (
            <div
              style={{
                background: '#fff',
                borderRadius: 12,
                border: '1px solid var(--color-border, #D9D3C5)',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--color-text-muted, #7A6A58)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.5px',
                  }}
                >
                  Allocated Invoices
                </span>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-muted, #7A6A58)' }}>
                  Total Allocated: ₹{fmt(totalAllocated)}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {allocations.map(a => (
                  <div
                    key={a.allocationId}
                    style={{
                      background: 'var(--color-surface-offset, #F5F1E8)',
                      borderRadius: 8,
                      padding: '10px 12px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-primary, #3B2A1F)' }}>
                        📄 {a.invoiceNumber}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--color-text-muted, #7A6A58)', marginTop: 2 }}>
                        {a.projectName} {a.siteLocation ? `• ${a.siteLocation}` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 13, color: 'var(--color-text-muted, #7A6A58)' }}>₹</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={a.allocatedAmount}
                        onChange={e => handleAllocationChange(a.allocationId, e.target.value)}
                        style={{
                          width: '110px',
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--color-border, #D9D3C5)',
                          background: '#fff',
                          fontSize: 13,
                          fontWeight: 700,
                          textAlign: 'right',
                          color: 'var(--color-success, #5A7A2E)',
                          fontVariantNumeric: 'tabular-nums',
                          outline: 'none',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              {/* Live Advance / Over-allocation Badge */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingTop: 8,
                  borderTop: '1px solid rgba(59,42,31,0.06)',
                }}
              >
                {isOverAllocated ? (
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-error, #8B2E2E)' }}>
                    ⚠️ Over-allocated by ₹{fmt(totalAllocated - parsedAmount)}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#8C6527' }}>
                    ⚡ Unallocated Advance: <strong>₹{fmt(unallocatedAdvance)}</strong>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Notes */}
          <div>
            <label
              style={{
                display: 'block',
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--color-text-muted, #7A6A58)',
                marginBottom: 6,
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
                fontFamily: 'Work Sans, sans-serif',
              }}
            >
              Notes / Remarks
            </label>
            <textarea
              rows={2}
              placeholder="e.g. TDS deducted 2%, ledger page 14 reference…"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              style={{
                width: '100%',
                padding: '9px 12px',
                borderRadius: 10,
                border: '1px solid var(--color-border, #D9D3C5)',
                background: '#fff',
                fontSize: 13,
                fontFamily: 'Work Sans, sans-serif',
                boxSizing: 'border-box',
                outline: 'none',
                resize: 'none',
              }}
            />
          </div>

          {/* Action Buttons inside form */}
          <div
            style={{
              display: 'flex',
              gap: 10,
              paddingTop: 6,
              alignItems: 'center',
              justifyContent: 'flex-end',
            }}
          >
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              style={{
                padding: '10px 18px',
                borderRadius: 10,
                background: 'var(--color-surface-offset, #F5F1E8)',
                color: 'var(--color-text-muted, #7A6A58)',
                fontSize: 13,
                fontWeight: 600,
                border: '1px solid var(--color-border, #D9D3C5)',
                cursor: 'pointer',
                fontFamily: 'Work Sans, sans-serif',
              }}
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={submitting || isOverAllocated}
              style={{
                padding: '10px 22px',
                borderRadius: 10,
                background: isOverAllocated ? 'var(--color-border, #D9D3C5)' : 'var(--color-primary, #3B2A1F)',
                color: isOverAllocated ? 'var(--color-text-muted, #7A6A58)' : 'var(--color-accent, #C8A96A)',
                fontSize: 13,
                fontWeight: 700,
                border: 'none',
                cursor: submitting || isOverAllocated ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                boxShadow: isOverAllocated ? 'none' : '0 2px 6px rgba(59,42,31,0.2)',
                fontFamily: 'Work Sans, sans-serif',
              }}
            >
              {submitting ? 'Saving Changes…' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}
