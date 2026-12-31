const icons = {
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  document: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8m-8 4h6"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  flag: '<path d="M12 8v4m0 4h.01"/><circle cx="12" cy="12" r="9"/>',
  info: '<path d="M12 12v4m0-8h.01"/><circle cx="12" cy="12" r="9"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  payment: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h3"/>',
  back: '<path d="m12 19-7-7 7-7m-7 7h14"/>',
}

const statusLabels = {
  reviewing: 'Reading receipt',
  pending: 'Needs approval',
  approved: 'Approved',
  paid: 'Paid',
  rejected: 'Declined',
  payout_issue: 'Payment issue',
}

let activeDialog

function make(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

function icon(name, size = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', size)
  svg.setAttribute('height', size)
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.7')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = icons[name]
  return svg
}

function button(text, style, onClick) {
  const node = make('button', `review-button review-button--${style}`, text)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

function money(amount, currency) {
  if (!Number.isFinite(amount)) return '—'
  if (!currency) return (amount / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })
  try {
    const format = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    return format.format(amount / 10 ** format.resolvedOptions().maximumFractionDigits)
  } catch {
    return `${(amount / 100).toFixed(2)} ${currency}`
  }
}

function formatDate(value, includeTime = false) {
  if (!value) return '—'
  const isCalendarDate = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const date = new Date(isCalendarDate ? `${value}T12:00:00` : value)
  if (Number.isNaN(date.getTime())) return '—'
  const options = { dateStyle: 'medium' }
  if (includeTime) options.timeStyle = 'short'
  return new Intl.DateTimeFormat(undefined, options).format(date)
}

function statusName(claim, settings) {
  if (claim.status === 'paid' && claim.payment?.state === 'simulated') return 'Simulated payout'
  if (claim.status === 'paid' && claim.payment?.state === 'transferred') {
    return settings.mode === 'stripe-test' || claim.payment.provider === 'stripe-test'
      ? 'Test transfer'
      : 'Transferred to Stripe'
  }
  return statusLabels[claim.status] || 'Submitted'
}

function section(title) {
  const node = make('section', 'review-section')
  node.append(make('h3', 'review-section-title', title))
  return node
}

function detail(label, value, secondary) {
  const item = make('div', 'review-detail')
  const term = make('dt', '', label)
  const description = make('dd', '', value || '—')
  if (secondary) description.append(make('span', 'review-detail-secondary', secondary))
  item.append(term, description)
  return item
}

function disclosure(title, content) {
  const node = make('details', 'review-disclosure')
  const summary = make('summary', '', title)
  summary.append(icon('chevron', 16))
  node.append(summary, content)
  return node
}

function receiptSection(claim) {
  const node = section('Receipt')
  if (!claim.receipt) {
    node.append(make('p', 'review-muted', 'No receipt is available for this claim.'))
    return node
  }

  const link = make('a', 'review-receipt')
  link.href = `/api/claims/${encodeURIComponent(claim.id)}/receipt`
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.setAttribute('aria-label', `Open original receipt ${claim.receipt.originalName || ''}`.trim())
  const mark = make('span', 'review-receipt-icon')
  mark.append(icon('document', 20))
  const identity = make('div', 'review-receipt-identity')
  const size = claim.receipt.bytes
  const mimeLabels = { 'application/pdf': 'PDF', 'image/png': 'PNG', 'image/jpeg': 'JPEG' }
  const type = mimeLabels[claim.receipt.mime] ?? 'Receipt'
  const meta = Number.isFinite(size)
    ? `${type} · ${size < 1024 ? `${size} B` : `${Math.round(size / 1024).toLocaleString()} KB`}`
    : type
  identity.append(make('strong', '', claim.receipt.originalName || 'Original receipt'), make('small', '', meta))
  const open = make('span', 'review-receipt-open', 'Open original')
  open.append(icon('arrow', 15))
  link.append(mark, identity, open)
  node.append(link)
  return node
}

function automatedSection(review, status) {
  const node = section('Automated review')
  if (!review) {
    const message = status === 'reviewing'
      ? 'The receipt is being read and checked. The claim will appear in the approval queue when the review finishes.'
      : 'There are no automated findings for this claim.'
    const waiting = make('p', 'review-muted', message)
    waiting.setAttribute('role', 'status')
    node.append(waiting)
    return node
  }

  const ready = review.recommendation === 'ready'
  const summary = make('div', `review-recommendation review-recommendation--${ready ? 'ready' : 'flag'}`)
  const summaryIcon = make('span', 'review-recommendation-icon')
  summaryIcon.append(icon(ready ? 'check' : 'flag', 19))
  const summaryCopy = make('div', 'review-recommendation-copy')
  const heading = ready ? 'Recommended for approval' : 'Needs closer review'
  const fallback = ready ? 'The claim passed the available checks.' : 'Verify the flagged items against the original receipt.'
  summaryCopy.append(make('strong', '', heading), make('p', '', review.summary || fallback))
  summary.append(summaryIcon, summaryCopy)
  node.append(summary)

  const extracted = review.extracted
  if (extracted && (extracted.merchant || extracted.totalMinor != null || extracted.date || extracted.currency)) {
    const extractedDetails = make('dl', 'review-details review-details--extracted')
    if (extracted.merchant) extractedDetails.append(detail('Receipt merchant', extracted.merchant))
    if (extracted.totalMinor != null) {
      const origin = extracted.currency ? null : 'Currency unclear'
      extractedDetails.append(detail('Receipt total', money(extracted.totalMinor, extracted.currency), origin))
    }
    if (extracted.date) extractedDetails.append(detail('Receipt date', formatDate(extracted.date)))
    if (extracted.totalMinor == null && extracted.currency) extractedDetails.append(detail('Receipt currency', extracted.currency))
    node.append(extractedDetails)
  }

  if (review.checks?.length) {
    const checks = make('ul', 'review-checks')
    const ordered = [...review.checks].sort((a, b) => Number(b.status === 'flag') - Number(a.status === 'flag'))
    for (const check of ordered) {
      const state = ['pass', 'flag'].includes(check.status) ? check.status : 'info'
      const item = make('li', `review-check review-check--${state}`)
      const mark = make('span', 'review-check-icon')
      mark.append(icon(state === 'pass' ? 'check' : state, 15))
      const text = make('div', 'review-check-text')
      const label = make('strong', '', check.label)
      const spokenState = { pass: 'Passed', flag: 'Flagged', info: 'Information' }[state]
      label.append(make('span', 'review-sr-only', ` · ${spokenState}`))
      text.append(label, make('p', '', check.detail))
      item.append(mark, text)
      checks.append(item)
    }
    node.append(checks)
  }

  if (extracted?.text) {
    node.append(disclosure('View extracted receipt text', make('pre', 'review-extracted-text', extracted.text)))
  }
  return node
}

function paymentSection(claim, settings) {
  const node = section('Payout')
  const payment = claim.payment
  const card = make('div', 'review-payment')
  const mark = make('span', 'review-payment-icon')
  mark.append(icon('payment', 20))
  const content = make('div', 'review-payment-copy')
  let title = 'Payout queued'
  let summary = 'Approval is recorded. The payout is being processed.'
  if (payment?.state === 'simulated') {
    title = 'Simulated payout recorded'
    summary = 'The approved amount was recorded in the payment simulation.'
  } else if (payment?.state === 'transferred') {
    const isTest = settings.mode === 'stripe-test' || payment.provider === 'stripe-test'
    title = isTest ? 'Stripe test transfer recorded' : 'Transferred to Stripe'
    summary = isTest
      ? 'Stripe recorded this transfer in its test environment.'
      : 'Stripe credited the recipient’s connected balance. Their Stripe payout schedule controls bank settlement.'
  } else if (claim.status === 'payout_issue') {
    title = 'Payout requires attention'
    summary = payment?.error || 'The payout could not be confirmed. Check the payout record before sending funds again.'
  } else if (claim.status === 'paid') {
    title = 'Payout recorded'
    summary = 'The payout was recorded for this claim.'
  }
  content.append(make('strong', '', title), make('p', '', summary))
  if (payment?.id) content.append(make('code', 'review-payment-reference', payment.id))
  card.append(mark, content)
  node.append(card)
  return node
}

function activitySection(events) {
  const node = section('Activity')
  const list = make('ol', 'review-activity')
  const orderedEvents = [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  for (const event of orderedEvents) {
    const item = make('li', 'review-activity-item')
    const heading = make('div', 'review-activity-heading')
    heading.append(make('strong', '', event.label))
    if (event.at) {
      const time = make('time', '', formatDate(event.at, true))
      time.dateTime = event.at
      heading.append(time)
    }
    item.append(heading)
    if (event.note) item.append(make('p', '', event.note))
    list.append(item)
  }
  node.append(list)
  return node
}

function approvalCopy(claim, settings) {
  const amount = money(claim.amountMinor, claim.currency)
  const name = claim.name || 'the recipient'
  if (settings.mode === 'stripe-live') {
    return {
      title: `Approve ${amount}?`,
      description: `This authorizes a transfer of ${amount} to the connected Stripe account for ${name}.`,
      action: 'Approve and transfer',
    }
  }
  if (settings.mode === 'stripe-test') {
    return {
      title: `Approve ${amount}?`,
      description: `This records your approval and sends a Stripe test transfer for ${name}.`,
      action: 'Approve test transfer',
    }
  }
  return {
    title: `Approve ${amount}?`,
    description: `This records your approval and a simulated payout for ${name}.`,
    action: 'Approve and simulate',
  }
}

export function openReview({ claim, settings = {}, api, notify, onChange }) {
  activeDialog?.close()

  const dialog = make('dialog', 'review-dialog')
  const titleId = 'review-drawer-title'
  dialog.setAttribute('aria-labelledby', titleId)
  const shell = make('div', 'review-shell')
  const header = make('header', 'review-header')
  const heading = make('div', 'review-header-copy')
  const title = make('h2', '', 'Claim details')
  title.id = titleId
  heading.append(title)
  if (claim.reference) heading.append(make('p', 'review-reference', claim.reference))

  const close = make('button', 'review-close')
  close.type = 'button'
  close.setAttribute('aria-label', 'Close claim details')
  close.append(icon('close', 20))
  header.append(heading, close)

  const body = make('div', 'review-body')
  body.tabIndex = 0
  body.setAttribute('aria-label', 'Claim details and review')
  const footer = make('footer', 'review-footer')
  const footerStatus = make('p', 'review-error')
  footerStatus.setAttribute('role', 'alert')
  footerStatus.hidden = true

  let current = claim
  let confirmation = null
  let processing = false
  let refreshing = false
  const trigger = document.activeElement

  function dismiss() {
    if (!processing) dialog.close()
  }

  function showError(text) {
    footerStatus.textContent = text
    footerStatus.hidden = !text
  }

  function renderBody() {
    const overview = make('section', 'review-overview')
    const merchant = make('h3', 'review-merchant', current.merchant || 'Reimbursement claim')
    const overviewTop = make('div', 'review-overview-top')
    const statusClass = Object.hasOwn(statusLabels, current.status) ? current.status : 'reviewing'
    const status = make('span', `review-status review-status--${statusClass}`, statusName(current, settings))
    const amount = make('p', 'review-amount')
    amount.append(make('span', 'review-sr-only', 'Amount claimed '), money(current.amountMinor, current.currency))
    const merchantGroup = make('div', 'review-overview-merchant')
    merchantGroup.append(merchant, status)
    overviewTop.append(merchantGroup, amount)
    const details = make('dl', 'review-details')
    details.append(
      detail('Submitted by', current.name, current.email),
      detail('Expense date', formatDate(current.expenseDate)),
      detail('Category', current.category),
      detail('Submitted', formatDate(current.submittedAt)),
    )
    overview.append(overviewTop, details)
    if (current.description) {
      const purpose = make('div', 'review-purpose')
      purpose.append(make('h4', '', 'Business purpose'), make('p', '', current.description))
      overview.append(purpose)
    }

    body.replaceChildren(overview, receiptSection(current), automatedSection(current.review, current.status))
    if (current.payment || ['approved', 'paid', 'payout_issue'].includes(current.status)) {
      body.append(paymentSection(current, settings))
    }
    if (current.events?.length) body.append(activitySection(current.events))
  }

  async function save(kind, note) {
    if (processing) return
    processing = true
    showError('')
    renderFooter()
    close.disabled = true
    try {
      const url = `/api/claims/${encodeURIComponent(current.id)}/`
      const options = { method: 'POST' }
      if (kind !== 'retry') options.body = { decision: kind, note: note.trim() }
      const result = await api(`${url}${kind === 'retry' ? 'retry' : 'decision'}`, options)
      current = result.claim
    } catch (error) {
      processing = false
      close.disabled = false
      renderFooter()
      showError(error?.message || 'Could not update this claim. Try again.')
      return
    }

    processing = false
    confirmation = null
    close.disabled = false
    renderBody()
    renderFooter()
    body.scrollTo(0, 0)
    close.focus()
    onChange?.(current)
    if (kind === 'reject') notify?.('Claim declined.')
    else if (current.status === 'payout_issue') notify?.('Payment requires attention.')
    else if (current.payment?.state === 'simulated') notify?.('Simulated payout recorded.')
    else if (current.payment?.state === 'transferred') notify?.('Stripe transfer recorded.')
    else notify?.('Claim updated.')
  }

  function startConfirmation(kind) {
    confirmation = { kind, note: '' }
    showError('')
    renderFooter()
    footer.querySelector('h3')?.focus()
  }

  function leaveConfirmation() {
    confirmation = null
    showError('')
    renderFooter()
    footer.querySelector('button')?.focus()
  }

  function renderFooter() {
    footer.replaceChildren(footerStatus)
    footer.hidden = false
    if (confirmation) {
      const { kind } = confirmation
      const copy = kind === 'approve' ? approvalCopy(current, settings) : {
        title: 'Decline this claim?',
        description: 'The claim will close and its tracking page will show it was declined.',
        action: 'Decline claim',
      }
      const form = make('form', 'review-confirm')
      const confirmTitle = make('h3', 'review-confirm-title', copy.title)
      confirmTitle.tabIndex = -1
      const description = make('p', 'review-confirm-copy', copy.description)
      const label = make('label', 'review-note-label', kind === 'reject' ? 'Reason for declining' : 'Reviewer note (optional)')
      const input = make('textarea', 'review-note')
      input.id = 'review-decision-note'
      input.name = 'note'
      input.rows = 2
      input.maxLength = 500
      input.required = kind === 'reject'
      input.value = confirmation.note
      input.disabled = processing
      input.addEventListener('input', () => {
        confirmation.note = input.value
      })
      label.htmlFor = input.id
      const actions = make('div', 'review-confirm-actions')
      const back = button('Back', 'plain', leaveConfirmation)
      back.prepend(icon('back', 16))
      back.disabled = processing
      const submit = make('button', `review-button review-button--${kind === 'reject' ? 'danger' : 'primary'}`, processing ? 'Saving…' : copy.action)
      submit.type = 'submit'
      submit.disabled = processing
      actions.append(back, submit)
      form.append(confirmTitle, description, label, input, actions)
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        if (kind === 'reject' && !input.value.trim()) {
          showError('Enter a reason for declining this claim.')
          input.focus()
          return
        }
        save(kind, input.value)
      })
      footer.append(form)
      return
    }

    const actions = make('div', 'review-footer-actions')
    if (current.status === 'pending') {
      const choice = make('div', 'review-footer-buttons')
      const decline = button('Decline', 'plain', () => startConfirmation('reject'))
      const approve = button('Approve claim', 'primary', () => startConfirmation('approve'))
      choice.append(decline, approve)
      actions.append(choice)
    } else if (current.status === 'payout_issue' && current.payment?.retryable) {
      const hint = make('p', 'review-footer-hint', 'This claim already has your approval.')
      const retry = button(processing ? 'Retrying…' : 'Retry payout', 'primary', () => save('retry', ''))
      retry.disabled = processing
      actions.append(hint, retry)
    } else {
      footer.hidden = true
    }
    footer.append(actions)
  }

  close.addEventListener('click', dismiss)
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dismiss()
  })
  dialog.addEventListener('cancel', (event) => {
    if (processing || confirmation) {
      event.preventDefault()
      if (!processing) leaveConfirmation()
    }
  })
  dialog.addEventListener('close', () => {
    clearInterval(refreshTimer)
    dialog.remove()
    if (activeDialog === dialog) activeDialog = null
    if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
  }, { once: true })

  renderBody()
  renderFooter()
  shell.append(header, body, footer)
  dialog.append(shell)
  document.body.append(dialog)
  activeDialog = dialog
  dialog.showModal()
  close.focus()
  const refreshTimer = setInterval(async () => {
    if (!dialog.open || refreshing || processing || !['reviewing', 'approved'].includes(current.status)) return
    refreshing = true
    try {
      const { claim: updated } = await api(`/api/claims/${encodeURIComponent(current.id)}`)
      if (dialog.open && !processing && updated?.status !== current.status && updated) {
        current = updated
        renderBody()
        renderFooter()
        onChange?.(current)
      }
    } catch {
      // The next refresh can recover when the connection returns.
    } finally {
      refreshing = false
    }
  }, 2500)
  return { close: dismiss }
}
