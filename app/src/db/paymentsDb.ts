import { supabase } from './supabaseClient'
import type { Payment, PaymentAllocation, ClientOutstandingSummary, InvoicePaymentStatus } from './types'

export interface PaymentAllocationPlanItem {
  invoiceId: number
  invoiceNumber: string
  invoiceDate: string
  workOrderRef: string | null
  billingPeriod: string
  netReceivable: number
  alreadyReceived: number
  balanceDue: number
  allocatedNow: number
  newBalanceDue: number
  newStatus: InvoicePaymentStatus
  isSelected?: boolean
}

export interface FifoAllocationPreview {
  items: PaymentAllocationPlanItem[]
  totalAllocated: number
  unallocatedAdvance: number
}

// ─── Fetch Client Outstanding Bills (FIFO Order) ──────────────────────────────

/**
 * Fetches all finalized invoices for a client that have an outstanding balance,
 * sorted in ASCENDING order (oldest invoice_date, then invoice_number).
 */
export async function getClientOutstandingBills(clientId: number) {
  const { data, error } = await supabase
    .from('invoices')
    .select(`
      id,
      invoice_number,
      invoice_date,
      billing_from,
      billing_to,
      net_receivable,
      status,
      bank_account_id,
      project_id,
      projects(name, site_location),
      work_orders(wo_reference),
      bank_accounts(id, account_name, account_number, ifsc, bank_name, branch, nickname)
    `)
    .eq('client_id', clientId)
    .eq('status', 'final')
    .order('invoice_date', { ascending: true })
    .order('invoice_number', { ascending: true })

  if (error) {
    throw error
  }

  const invoices = data ?? []
  if (invoices.length === 0) return []

  // Do not treat a failed allocation lookup as an unpaid balance.
  const allocsMap = new Map<number, number>()
  const invIds = invoices.map(i => i.id)
  const { data: allocData, error: allocationError } = await (supabase
    .from('payment_allocations') as any)
    .select('invoice_id, allocated_amount')
    .in('invoice_id', invIds)

  if (allocationError) throw allocationError
  for (const a of allocData ?? []) {
    const prev = allocsMap.get(a.invoice_id) ?? 0
    allocsMap.set(a.invoice_id, prev + (Number(a.allocated_amount) || 0))
  }

  return invoices
    .map(inv => {
      const alreadyReceived = allocsMap.get(inv.id) ?? 0
      const netReceivable = Number(inv.net_receivable ?? 0)
      const balanceDue = Math.max(0, Math.round((netReceivable - alreadyReceived) * 100) / 100)
      const woRef = (inv.work_orders as any)?.wo_reference ?? null
      const bank = (inv as any).bank_accounts ?? null

      return {
        id: inv.id,
        projectId: inv.project_id,
        siteName: (inv.projects as any)?.site_location || (inv.projects as any)?.name || 'No site assigned',
        invoiceNumber: inv.invoice_number,
        invoiceDate: inv.invoice_date,
        billingPeriod: `${inv.billing_from} → ${inv.billing_to}`,
        workOrderRef: woRef,
        netReceivable,
        alreadyReceived,
        balanceDue,
        bankAccountId: (inv as any).bank_account_id ? Number((inv as any).bank_account_id) : null,
        bankAccount: bank ? {
          id: Number(bank.id),
          accountName: String(bank.account_name ?? ''),
          accountNumber: String(bank.account_number ?? ''),
          ifsc: String(bank.ifsc ?? ''),
          bankName: String(bank.bank_name ?? ''),
          branch: bank.branch ? String(bank.branch) : null,
          nickname: bank.nickname ? String(bank.nickname) : null,
        } : null,
      }
    })
    .filter(inv => inv.balanceDue > 0.01)
}

// ─── Simulate FIFO Allocation ──────────────────────────────────────────────────

/**
 * Computes how a given payment amount will be distributed across the client's
 * outstanding bills in ascending order (FIFO), without touching the database.
 * If selectedInvoiceIds is provided and non-empty, only those bills are allocated to,
 * in chronological FIFO order.
 */
export function calculateFifoAllocation(
  bills: Awaited<ReturnType<typeof getClientOutstandingBills>>,
  paymentAmount: number,
  selectedInvoiceIds?: number[],
): FifoAllocationPreview {
  let remaining = Math.max(0, Math.round(paymentAmount * 100) / 100)
  const items: PaymentAllocationPlanItem[] = []
  const hasCustomSelection = Boolean(selectedInvoiceIds && selectedInvoiceIds.length > 0)
  const selectedSet = hasCustomSelection ? new Set(selectedInvoiceIds) : null

  for (const bill of bills) {
    const isSelected = !hasCustomSelection || (selectedSet?.has(bill.id) ?? false)

    if (!isSelected) {
      items.push({
        invoiceId: bill.id,
        invoiceNumber: bill.invoiceNumber,
        invoiceDate: bill.invoiceDate,
        workOrderRef: bill.workOrderRef,
        billingPeriod: bill.billingPeriod,
        netReceivable: bill.netReceivable,
        alreadyReceived: bill.alreadyReceived,
        balanceDue: bill.balanceDue,
        allocatedNow: 0,
        newBalanceDue: bill.balanceDue,
        newStatus: bill.alreadyReceived > 0.01 ? 'partially_cleared' : 'uncleared',
        isSelected: false,
      })
      continue
    }

    if (remaining <= 0) {
      items.push({
        invoiceId: bill.id,
        invoiceNumber: bill.invoiceNumber,
        invoiceDate: bill.invoiceDate,
        workOrderRef: bill.workOrderRef,
        billingPeriod: bill.billingPeriod,
        netReceivable: bill.netReceivable,
        alreadyReceived: bill.alreadyReceived,
        balanceDue: bill.balanceDue,
        allocatedNow: 0,
        newBalanceDue: bill.balanceDue,
        newStatus: bill.alreadyReceived > 0.01 ? 'partially_cleared' : 'uncleared',
        isSelected: true,
      })
      continue
    }

    const allocate = Math.min(remaining, bill.balanceDue)
    const roundedAllocate = Math.round(allocate * 100) / 100
    const newBalanceDue = Math.max(0, Math.round((bill.balanceDue - roundedAllocate) * 100) / 100)
    const newReceived = bill.alreadyReceived + roundedAllocate
    const newStatus: InvoicePaymentStatus = newBalanceDue <= 0.01 ? 'cleared' : (newReceived > 0.01 ? 'partially_cleared' : 'uncleared')

    items.push({
      invoiceId: bill.id,
      invoiceNumber: bill.invoiceNumber,
      invoiceDate: bill.invoiceDate,
      workOrderRef: bill.workOrderRef,
      billingPeriod: bill.billingPeriod,
      netReceivable: bill.netReceivable,
      alreadyReceived: bill.alreadyReceived,
      balanceDue: bill.balanceDue,
      allocatedNow: roundedAllocate,
      newBalanceDue,
      newStatus,
      isSelected: true,
    })

    remaining = Math.max(0, Math.round((remaining - roundedAllocate) * 100) / 100)
  }

  const totalAllocated = items.reduce((sum, item) => sum + item.allocatedNow, 0)
  const unallocatedAdvance = remaining

  return {
    items,
    totalAllocated,
    unallocatedAdvance,
  }
}

// ─── Record Single Invoice Payment (Method 1) ──────────────────────────────────

export interface RecordInvoicePaymentParams {
  invoiceId: number
  clientId: number
  amount: number
  paymentDate: string
  paymentMode?: string | null
  referenceNumber?: string | null
  notes?: string | null
}

export async function recordInvoicePayment(params: RecordInvoicePaymentParams): Promise<{
  ok: boolean
  paymentId?: number
  error?: string
}> {
  const { invoiceId, clientId, amount, paymentDate, paymentMode, referenceNumber, notes } = params

  if (amount <= 0) {
    return { ok: false, error: 'Amount must be greater than 0.' }
  }

  // 1. Create payment
  const { data: payment, error: payErr } = await (supabase
    .from('payments') as any)
    .insert({
      client_id: clientId,
      payment_date: paymentDate,
      amount,
      payment_mode: paymentMode || null,
      reference_number: referenceNumber || null,
      notes: notes || null,
    })
    .select()
    .single()

  if (payErr || !payment) {
    console.error('recordInvoicePayment - failed to create payment:', payErr)
    return { ok: false, error: payErr?.message ?? 'Failed to record payment.' }
  }

  // 2. Allocate payment to invoice
  const { error: allocErr } = await (supabase
    .from('payment_allocations') as any)
    .insert({
      payment_id: payment.id,
      invoice_id: invoiceId,
      allocated_amount: amount,
    })

  if (allocErr) {
    console.error('recordInvoicePayment - failed to allocate:', allocErr)
    // Rollback payment
    await (supabase.from('payments') as any).delete().eq('id', payment.id)
    return { ok: false, error: allocErr.message }
  }

  return { ok: true, paymentId: payment.id }
}

// ─── Record Lump-Sum Payment with FIFO Clearance (Method 2) ───────────────────

export interface RecordLumpSumPaymentParams {
  clientId: number
  amount: number
  paymentDate: string
  paymentMode?: string | null
  referenceNumber?: string | null
  notes?: string | null
  selectedInvoiceIds?: number[]
  siteProjectId?: number | null
}

export async function recordLumpSumPayment(params: RecordLumpSumPaymentParams): Promise<{
  ok: boolean
  paymentId?: number
  totalAllocated?: number
  unallocatedAdvance?: number
  allocationsCount?: number
  error?: string
}> {
  const { clientId, amount, paymentDate, paymentMode, referenceNumber, notes, selectedInvoiceIds } = params

  if (amount <= 0) {
    return { ok: false, error: 'Amount must be greater than 0.' }
  }

  // 1. Fetch outstanding bills
  const bills = await getClientOutstandingBills(clientId)
  if (params.siteProjectId !== undefined) {
    const selected = bills.filter(b => selectedInvoiceIds?.includes(b.id))
    if (!selectedInvoiceIds?.length || selected.length !== selectedInvoiceIds.length ||
        selected.some(b => b.projectId !== params.siteProjectId)) {
      return { ok: false, error: 'Select outstanding bills belonging to the chosen site. Please refresh and try again.' }
    }
    if (!Number.isFinite(amount) || Math.round(amount * 100) > Math.round(selected.reduce((sum, b) => sum + b.balanceDue, 0) * 100)) {
      return { ok: false, error: 'Payment exceeds the selected bills’ current balance. Please refresh and review the amount.' }
    }
  }
  const preview = calculateFifoAllocation(bills, amount, selectedInvoiceIds)

  // 2. Create payment record
  const { data: payment, error: payErr } = await (supabase
    .from('payments') as any)
    .insert({
      client_id: clientId,
      payment_date: paymentDate,
      amount,
      payment_mode: paymentMode || null,
      reference_number: referenceNumber || null,
      notes: notes || null,
    })
    .select()
    .single()

  if (payErr || !payment) {
    console.error('recordLumpSumPayment - failed to insert payment:', payErr)
    return { ok: false, error: payErr?.message ?? 'Failed to insert payment record.' }
  }

  // 3. Insert allocations for all bills with allocatedNow > 0
  const activeAllocations = preview.items
    .filter(i => i.allocatedNow > 0)
    .map(i => ({
      payment_id: payment.id,
      invoice_id: i.invoiceId,
      allocated_amount: i.allocatedNow,
    }))

  if (activeAllocations.length > 0) {
    const { error: allocErr } = await (supabase
      .from('payment_allocations') as any)
      .insert(activeAllocations)

    if (allocErr) {
      console.error('recordLumpSumPayment - failed to insert allocations:', allocErr)
      await (supabase.from('payments') as any).delete().eq('id', payment.id)
      return { ok: false, error: allocErr.message }
    }
  }

  return {
    ok: true,
    paymentId: payment.id,
    totalAllocated: preview.totalAllocated,
    unallocatedAdvance: preview.unallocatedAdvance,
    allocationsCount: activeAllocations.length,
  }
}

// ─── Client Advance Tracking ──────────────────────────────────────────────────

export interface ClientAdvancePayment {
  paymentId: number
  paymentDate: string
  totalAmount: number
  allocatedAmount: number
  unallocatedAmount: number
  referenceNumber: string | null
  notes: string | null
}

export interface ClientAdvancesResult {
  totalPaid: number
  totalAllocated: number
  unallocatedAdvance: number
  advancePayments: ClientAdvancePayment[]
}

/**
 * Returns the unallocated advance balance for a client and the breakdown
 * of payments that have unallocated amounts.
 */
export async function getClientAdvances(clientId: number): Promise<ClientAdvancesResult> {
  const { data: payments, error } = await (supabase
    .from('payments') as any)
    .select(`
      id,
      payment_date,
      amount,
      reference_number,
      notes,
      payment_allocations(id, allocated_amount)
    `)
    .eq('client_id', clientId)
    .order('payment_date', { ascending: true })

  if (error || !payments) {
    console.error('getClientAdvances error:', error)
    return { totalPaid: 0, totalAllocated: 0, unallocatedAdvance: 0, advancePayments: [] }
  }

  let totalPaid = 0
  let totalAllocated = 0
  const advancePayments: ClientAdvancePayment[] = []

  for (const p of payments) {
    const pAmount = Number(p.amount ?? 0)
    totalPaid += pAmount

    const allocations = (p.payment_allocations ?? []) as any[]
    const pAllocated = allocations.reduce((sum, a) => sum + (Number(a.allocated_amount) || 0), 0)
    totalAllocated += pAllocated

    const unallocated = Math.max(0, Math.round((pAmount - pAllocated) * 100) / 100)
    if (unallocated > 0.01) {
      advancePayments.push({
        paymentId: p.id,
        paymentDate: p.payment_date,
        totalAmount: pAmount,
        allocatedAmount: pAllocated,
        unallocatedAmount: unallocated,
        referenceNumber: p.reference_number ?? null,
        notes: p.notes ?? null,
      })
    }
  }

  const unallocatedAdvance = Math.max(0, Math.round((totalPaid - totalAllocated) * 100) / 100)

  return {
    totalPaid,
    totalAllocated,
    unallocatedAdvance,
    advancePayments,
  }
}

// ─── Apply Advance to a Specific Invoice ──────────────────────────────────────

/**
 * Takes available advance from a client's payments and allocates it to an invoice.
 */
export async function applyAdvanceToInvoice(
  clientId: number,
  invoiceId: number,
  amountToApply: number,
): Promise<{ ok: boolean; error?: string }> {
  if (amountToApply <= 0) return { ok: false, error: 'Amount must be greater than 0.' }

  const advances = await getClientAdvances(clientId)
  if (advances.unallocatedAdvance < amountToApply - 0.01) {
    return { ok: false, error: `Available advance is only ₹${advances.unallocatedAdvance.toFixed(2)}.` }
  }

  let remainingToApply = Math.round(amountToApply * 100) / 100

  for (const adv of advances.advancePayments) {
    if (remainingToApply <= 0) break

    const take = Math.min(adv.unallocatedAmount, remainingToApply)
    const roundedTake = Math.round(take * 100) / 100

    // Check if an allocation already exists for this (payment_id, invoice_id)
    const { data: existing } = await (supabase
      .from('payment_allocations') as any)
      .select('id, allocated_amount')
      .eq('payment_id', adv.paymentId)
      .eq('invoice_id', invoiceId)
      .maybeSingle()

    if (existing) {
      const newAmount = Math.round((Number(existing.allocated_amount) + roundedTake) * 100) / 100
      const { error: updErr } = await (supabase
        .from('payment_allocations') as any)
        .update({ allocated_amount: newAmount })
        .eq('id', existing.id)

      if (updErr) return { ok: false, error: updErr.message }
    } else {
      const { error: insErr } = await (supabase
        .from('payment_allocations') as any)
        .insert({
          payment_id: adv.paymentId,
          invoice_id: invoiceId,
          allocated_amount: roundedTake,
        })

      if (insErr) return { ok: false, error: insErr.message }
    }

    remainingToApply = Math.max(0, Math.round((remainingToApply - roundedTake) * 100) / 100)
  }

  return { ok: true }
}

// ─── Delete Payment ───────────────────────────────────────────────────────────

export async function deletePayment(paymentId: number): Promise<{ ok: boolean; error?: string }> {
  // Cascades to allocations in DB
  const { error } = await (supabase.from('payments') as any)
    .delete()
    .eq('id', paymentId)

  if (error) {
    console.error('deletePayment error:', error)
    return { ok: false, error: error.message }
  }

  return { ok: true }
}

// ─── Update Payment ───────────────────────────────────────────────────────────

export interface UpdatePaymentParams {
  paymentId: number
  paymentDate: string
  amount: number
  paymentMode?: string | null
  referenceNumber?: string | null
  notes?: string | null
  allocations?: {
    allocationId: number
    invoiceId: number
    allocatedAmount: number
  }[]
}

export async function updatePayment(params: UpdatePaymentParams): Promise<{
  ok: boolean
  error?: string
}> {
  const { paymentId, paymentDate, amount, paymentMode, referenceNumber, notes, allocations } = params

  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Payment amount must be greater than 0.' }
  }

  if (!paymentDate) {
    return { ok: false, error: 'Payment date is required.' }
  }

  // If allocations provided, check that sum of allocated amounts does not exceed total payment amount
  if (allocations && allocations.length > 0) {
    const totalAllocated = allocations.reduce((sum, a) => sum + (Number(a.allocatedAmount) || 0), 0)
    if (Math.round(totalAllocated * 100) > Math.round(amount * 100)) {
      return {
        ok: false,
        error: `Total invoice allocations (₹${totalAllocated}) cannot exceed the payment amount (₹${amount}).`,
      }
    }

    for (const a of allocations) {
      if (a.allocatedAmount < 0) {
        return { ok: false, error: 'Allocation amounts cannot be negative.' }
      }
    }
  }

  // 1. Update payments table
  const { error: payErr } = await (supabase.from('payments') as any)
    .update({
      payment_date: paymentDate,
      amount,
      payment_mode: paymentMode || null,
      reference_number: referenceNumber?.trim() || null,
      notes: notes?.trim() || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', paymentId)

  if (payErr) {
    console.error('updatePayment error:', payErr)
    return { ok: false, error: payErr.message }
  }

  // 2. Update allocations if provided
  if (allocations) {
    for (const a of allocations) {
      if (a.allocatedAmount <= 0) {
        // If allocation reduced to 0, remove it
        const { error: delErr } = await (supabase.from('payment_allocations') as any)
          .delete()
          .eq('id', a.allocationId)
        if (delErr) {
          console.error('updatePayment allocation delete error:', delErr)
        }
      } else {
        // Update the allocated amount
        const { error: allocErr } = await (supabase.from('payment_allocations') as any)
          .update({
            allocated_amount: a.allocatedAmount,
          })
          .eq('id', a.allocationId)
        if (allocErr) {
          console.error('updatePayment allocation update error:', allocErr)
          return { ok: false, error: allocErr.message }
        }
      }
    }
  }

  return { ok: true }
}

// ─── Client Summaries for Dashboard & Statements ──────────────────────────────

export async function getClientOutstandingSummaries(): Promise<ClientOutstandingSummary[]> {
  // 1. Fetch clients and finalized invoices
  const [invoicesRes, clientsRes] = await Promise.all([
    supabase
      .from('invoices')
      .select('id, client_id, net_receivable, status')
      .eq('status', 'final'),
    supabase
      .from('clients')
      .select('id, name')
      .eq('is_active', true)
      .order('name', { ascending: true }),
  ])

  if (clientsRes.error) {
    console.error('getClientOutstandingSummaries clients error:', clientsRes.error)
    return []
  }

  const clients = clientsRes.data ?? []
  const invoices = invoicesRes.data ?? []

  // 2. Safely fetch payment allocations and payments
  const allocsByInvoice = new Map<number, number>()
  const allocsByPayment = new Map<number, number>()
  let payments: any[] = []

  try {
    const [allocsData, paymentsData] = await Promise.all([
      (supabase.from('payment_allocations') as any).select('id, payment_id, invoice_id, allocated_amount'),
      (supabase.from('payments') as any).select('id, client_id, amount'),
    ])

    if (allocsData?.data) {
      for (const a of allocsData.data) {
        const amt = Number(a.allocated_amount) || 0
        allocsByInvoice.set(a.invoice_id, (allocsByInvoice.get(a.invoice_id) ?? 0) + amt)
        allocsByPayment.set(a.payment_id, (allocsByPayment.get(a.payment_id) ?? 0) + amt)
      }
    }
    if (paymentsData?.data) {
      payments = paymentsData.data
    }
  } catch (err) {
    console.warn('getClientOutstandingSummaries payments query notice:', err)
  }

  const summaries: ClientOutstandingSummary[] = []

  for (const c of clients) {
    const clientInvoices = invoices.filter(i => i.client_id === c.id)
    const clientPayments = payments.filter((p: any) => p.client_id === c.id)

    let totalInvoiced = 0
    let totalReceived = 0
    let totalPending = 0
    let pendingInvoicesCount = 0

    for (const inv of clientInvoices) {
      const net = Number(inv.net_receivable ?? 0)
      totalInvoiced += net

      const received = allocsByInvoice.get(inv.id) ?? 0
      totalReceived += received

      const balance = Math.max(0, Math.round((net - received) * 100) / 100)
      if (balance > 0.01) {
        totalPending += balance
        pendingInvoicesCount += 1
      }
    }

    // Client total payments vs total allocations for unallocated advance
    let totalClientPaid = 0
    let totalClientAllocated = 0
    for (const p of clientPayments) {
      totalClientPaid += Number(p.amount ?? 0)
      totalClientAllocated += allocsByPayment.get(p.id) ?? 0
    }

    const unallocatedAdvance = Math.max(0, Math.round((totalClientPaid - totalClientAllocated) * 100) / 100)

    // Only include clients who have had invoices or payments
    if (totalInvoiced > 0 || totalClientPaid > 0) {
      summaries.push({
        client_id: c.id,
        client_name: c.name,
        total_invoiced: Math.round(totalInvoiced * 100) / 100,
        total_received: Math.round(totalReceived * 100) / 100,
        total_pending: Math.round(totalPending * 100) / 100,
        unallocated_advance: unallocatedAdvance,
        pending_invoices_count: pendingInvoicesCount,
      })
    }
  }

  return summaries.sort((a, b) => b.total_pending - a.total_pending)
}

// ─── Site-wise Payments Ledger & Reconciliation ───────────────────────────────

export interface SitePaymentAllocationDetail {
  allocationId: number
  invoiceId: number
  invoiceNumber: string
  invoiceDate: string
  allocatedAmount: number
  projectId: number | null
  projectName: string
  siteLocation: string | null
}

export interface SitePaymentRecord {
  id: number
  clientId: number
  clientName: string
  paymentDate: string
  amount: number
  paymentMode: string | null
  referenceNumber: string | null
  notes: string | null
  createdAt: string
  allocations: SitePaymentAllocationDetail[]
  totalAllocated: number
  unallocatedAdvance: number
  siteNames: string[]
  projectIds: (number | null)[]
}

export interface SiteFinancialSummary {
  projectId: number | 'unassigned' | 'all'
  projectName: string
  siteLocation: string | null
  totalBilled: number
  totalReceived: number
  balanceOutstanding: number
  paymentCount: number
}

export interface SitePaymentsLedgerResult {
  payments: SitePaymentRecord[]
  siteSummaries: SiteFinancialSummary[]
}

export async function getSitePaymentsLedger(clientId?: number): Promise<SitePaymentsLedgerResult> {
  try {
    // 1. Fetch clients, projects, finalized invoices, payments, and allocations in parallel
    const invoicesQuery = supabase
      .from('invoices')
      .select('id, invoice_number, invoice_date, net_receivable, project_id, client_id, status')
      .eq('status', 'final')

    const projectsQuery = supabase
      .from('projects')
      .select('id, name, site_location, client_id, is_active')

    const clientsQuery = supabase
      .from('clients')
      .select('id, name')
      .eq('is_active', true)

    let paymentsQuery = (supabase.from('payments') as any)
      .select('id, client_id, payment_date, amount, payment_mode, reference_number, notes, created_at')
      .order('payment_date', { ascending: false })
      .order('id', { ascending: false })

    if (clientId) {
      paymentsQuery = paymentsQuery.eq('client_id', clientId)
    }

    const allocsQuery = (supabase.from('payment_allocations') as any)
      .select('id, payment_id, invoice_id, allocated_amount')

    const [invoicesRes, projectsRes, clientsRes, paymentsRes, allocsRes] = await Promise.all([
      invoicesQuery,
      projectsQuery,
      clientsQuery,
      paymentsQuery,
      allocsQuery,
    ])

    const allInvoices = invoicesRes.data ?? []
    const allProjects = projectsRes.data ?? []
    const allClients = clientsRes.data ?? []
    const allPayments = paymentsRes.data ?? []
    const allAllocs = allocsRes.data ?? []

    // Build fast lookup maps
    const clientsMap = new Map<number, string>()
    allClients.forEach(c => clientsMap.set(c.id, c.name))

    const projectsMap = new Map<number, { name: string; site_location: string | null; client_id: number | null }>()
    allProjects.forEach(p => projectsMap.set(p.id, { name: p.name, site_location: p.site_location, client_id: p.client_id }))

    const invoicesMap = new Map<number, any>()
    allInvoices.forEach(inv => invoicesMap.set(inv.id, inv))

    // Allocations grouped by payment_id and by invoice_id
    const allocsByPayment = new Map<number, any[]>()
    const allocsByInvoice = new Map<number, number>()

    for (const a of allAllocs) {
      const pList = allocsByPayment.get(a.payment_id) ?? []
      pList.push(a)
      allocsByPayment.set(a.payment_id, pList)

      const prev = allocsByInvoice.get(a.invoice_id) ?? 0
      allocsByInvoice.set(a.invoice_id, prev + (Number(a.allocated_amount) || 0))
    }

    // Filter relevant invoices and projects if clientId is specified
    const clientInvoices = clientId ? allInvoices.filter(i => i.client_id === clientId) : allInvoices
    const clientProjects = clientId ? allProjects.filter(p => p.client_id === clientId) : allProjects

    // 2. Build payment records with detailed allocation info
    const payments: SitePaymentRecord[] = []

    for (const p of allPayments) {
      if (clientId && p.client_id !== clientId) continue

      const pAllocs = allocsByPayment.get(p.id) ?? []
      const detailedAllocs: SitePaymentAllocationDetail[] = []
      const siteNamesSet = new Set<string>()
      const projectIdsSet = new Set<number | null>()
      let totalAlloc = 0

      for (const a of pAllocs) {
        const inv = invoicesMap.get(a.invoice_id)
        const proj = inv?.project_id ? projectsMap.get(inv.project_id) : null
        const allocAmt = Number(a.allocated_amount) || 0
        totalAlloc += allocAmt

        const pId = inv?.project_id ?? null
        projectIdsSet.add(pId)

        const pName = proj?.name ?? (pId ? `Project #${pId}` : 'Unassigned Site')
        if (proj?.site_location) {
          siteNamesSet.add(`${pName} (${proj.site_location})`)
        } else {
          siteNamesSet.add(pName)
        }

        detailedAllocs.push({
          allocationId: a.id,
          invoiceId: a.invoice_id,
          invoiceNumber: inv?.invoice_number ?? `Inv #${a.invoice_id}`,
          invoiceDate: inv?.invoice_date ?? '',
          allocatedAmount: allocAmt,
          projectId: pId,
          projectName: pName,
          siteLocation: proj?.site_location ?? null,
        })
      }

      const pAmount = Number(p.amount) || 0
      const unallocated = Math.max(0, Math.round((pAmount - totalAlloc) * 100) / 100)

      payments.push({
        id: p.id,
        clientId: p.client_id,
        clientName: clientsMap.get(p.client_id) ?? 'Unknown Client',
        paymentDate: p.payment_date,
        amount: pAmount,
        paymentMode: p.payment_mode ?? null,
        referenceNumber: p.reference_number ?? null,
        notes: p.notes ?? null,
        createdAt: p.created_at,
        allocations: detailedAllocs,
        totalAllocated: Math.round(totalAlloc * 100) / 100,
        unallocatedAdvance: unallocated,
        siteNames: Array.from(siteNamesSet),
        projectIds: Array.from(projectIdsSet),
      })
    }

    // 3. Build Site Financial Summaries
    const siteSummaries: SiteFinancialSummary[] = []

    // Overall / All Sites summary
    let allBilled = 0
    let allReceived = 0

    for (const inv of clientInvoices) {
      allBilled += Number(inv.net_receivable) || 0
      allReceived += allocsByInvoice.get(inv.id) ?? 0
    }

    siteSummaries.push({
      projectId: 'all',
      projectName: 'All Sites',
      siteLocation: null,
      totalBilled: Math.round(allBilled * 100) / 100,
      totalReceived: Math.round(allReceived * 100) / 100,
      balanceOutstanding: Math.max(0, Math.round((allBilled - allReceived) * 100) / 100),
      paymentCount: payments.length,
    })

    // Per-project summaries
    for (const proj of clientProjects) {
      const projInvoices = clientInvoices.filter(i => i.project_id === proj.id)
      let projBilled = 0
      let projReceived = 0

      for (const inv of projInvoices) {
        projBilled += Number(inv.net_receivable) || 0
        projReceived += allocsByInvoice.get(inv.id) ?? 0
      }

      // Count payments touching this project
      const projPaymentCount = payments.filter(p => p.projectIds.includes(proj.id)).length

      // Only include project if it has invoices, payments, or is active
      if (proj.is_active || projBilled > 0 || projPaymentCount > 0) {
        siteSummaries.push({
          projectId: proj.id,
          projectName: proj.name,
          siteLocation: proj.site_location ?? null,
          totalBilled: Math.round(projBilled * 100) / 100,
          totalReceived: Math.round(projReceived * 100) / 100,
          balanceOutstanding: Math.max(0, Math.round((projBilled - projReceived) * 100) / 100),
          paymentCount: projPaymentCount,
        })
      }
    }

    // Check if there are unassigned site invoices
    const unassignedInvoices = clientInvoices.filter(i => i.project_id == null)
    if (unassignedInvoices.length > 0) {
      let unassignedBilled = 0
      let unassignedReceived = 0
      for (const inv of unassignedInvoices) {
        unassignedBilled += Number(inv.net_receivable) || 0
        unassignedReceived += allocsByInvoice.get(inv.id) ?? 0
      }
      const unassignedPaymentCount = payments.filter(p => p.projectIds.includes(null)).length

      siteSummaries.push({
        projectId: 'unassigned',
        projectName: 'Unassigned Site',
        siteLocation: null,
        totalBilled: Math.round(unassignedBilled * 100) / 100,
        totalReceived: Math.round(unassignedReceived * 100) / 100,
        balanceOutstanding: Math.max(0, Math.round((unassignedBilled - unassignedReceived) * 100) / 100),
        paymentCount: unassignedPaymentCount,
      })
    }

    return {
      payments,
      siteSummaries,
    }
  } catch (err) {
    console.error('getSitePaymentsLedger error:', err)
    return {
      payments: [],
      siteSummaries: [],
    }
  }
}


