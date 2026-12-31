const MAX_RECEIPT_SIZE = 8 * 1024 * 1024
const RECEIPT_EXTENSIONS = /\.(jpe?g|png|pdf)$/i
const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'application/pdf']
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,160}$/
const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const SUBMISSION_INTRODUCTION = 'For expenses you paid on behalf of your organization.'
const PAYOUT_HELP = {
  simulation: 'Approved requests record a simulated payout in this workspace.',
  'stripe-test': 'Approved requests create a Stripe test transfer.',
  'stripe-live': 'A payout starts after approval.',
}

function escapeHTML(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, character => HTML_ENTITIES[character])
}

function localDate() {
  const today = new Date()
  const parts = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
  return parts.map(part => String(part).padStart(2, '0')).join('-')
}

function readReceipt(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('The receipt could not be read. Choose the file again.'))
    reader.readAsDataURL(file)
  })
}

function trackingURL(token) {
  const url = new URL('/submit', location.origin)
  url.searchParams.set('claim', token)
  return url.href
}

function parseTrackingCode(value) {
  let token = value.trim()
  try {
    token = new URL(token).searchParams.get('claim') || token
  } catch {
    // A tracking code can be pasted without its URL.
  }
  return TOKEN_PATTERN.test(token) ? token : ''
}

function formatAmount(claim, defaultCurrency) {
  if (!Number.isSafeInteger(claim?.amountMinor)) return ''
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: claim.currency || defaultCurrency,
  }).format(claim.amountMinor / 100)
}

function prettyDate(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

function formMarkup(settings, inviteCode) {
  const { orgName, currency, categories, invite, inviteRequired } = settings
  if (inviteRequired && !invite) {
    return `
      <section class="reimb-panel reimb-invite">
        <h2>${inviteCode ? 'This invitation is unavailable' : 'An invitation is required'}</h2>
        <p>${inviteCode ? `Ask ${escapeHTML(orgName)} for a current submission link.` : `Use the submission link from ${escapeHTML(orgName)} to start a reimbursement request.`} You can track an existing request with its private link.</p>
      </section>`
  }

  return `
    <form class="reimb-panel reimb-form">
      <fieldset>
        <legend>Contact</legend>
        <div class="reimb-grid">
          <label class="reimb-field">
            <span>Full name</span>
            <input name="name" autocomplete="name" maxlength="100" value="${escapeHTML(invite?.name)}" ${invite?.name ? 'readonly' : ''} required>
          </label>
          <label class="reimb-field">
            <span>Work email</span>
            <input name="email" type="email" autocomplete="email" maxlength="254" value="${escapeHTML(invite?.email)}" ${invite?.email ? 'readonly' : ''} required>
          </label>
        </div>
      </fieldset>
      <fieldset>
        <legend>Expense details</legend>
        <div class="reimb-grid">
          <label class="reimb-field">
            <span>Merchant</span>
            <input name="merchant" maxlength="120" placeholder="e.g. Office supply store" required>
          </label>
          <label class="reimb-field">
            <span>Reimbursement amount</span>
            <span class="reimb-input-unit">
              <input name="amount" inputmode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" maxlength="14" placeholder="0.00" title="Enter a positive amount with up to two decimal places." required>
              <span>${escapeHTML(currency)}</span>
            </span>
          </label>
          <label class="reimb-field">
            <span>Expense date</span>
            <input name="expenseDate" type="date" max="${localDate()}" required>
          </label>
          <label class="reimb-field">
            <span>Category</span>
            <select name="category" required>
              <option value="">Choose a category</option>
              ${categories.map(category => `<option value="${escapeHTML(category)}">${escapeHTML(category)}</option>`).join('')}
            </select>
          </label>
          <label class="reimb-field reimb-span">
            <span>Business purpose</span>
            <textarea name="description" maxlength="2000" rows="3" placeholder="What was this expense for?" required></textarea>
          </label>
        </div>
      </fieldset>
      <fieldset>
        <legend>Receipt</legend>
        <div class="reimb-receipt-field">
          <input class="reimb-file-input" type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf" tabindex="-1" aria-hidden="true">
          <button type="button" class="reimb-upload" aria-describedby="reimb-upload-types">
            <span class="reimb-upload-icon" aria-hidden="true">↑</span>
            <span class="reimb-upload-copy">
              <span><strong>Choose a receipt</strong> <span class="reimb-drag-label">or drop it here</span></span>
              <small id="reimb-upload-types">JPG, PNG or PDF up to 8 MB</small>
            </span>
          </button>
          <div class="reimb-file-preview" hidden>
            <span class="reimb-file-icon" aria-hidden="true">✓</span>
            <span class="reimb-file-info"><strong></strong><small></small></span>
            <button type="button" class="reimb-remove" aria-label="Remove receipt">Remove</button>
          </div>
        </div>
      </fieldset>
      <p class="reimb-form-error" role="alert" hidden></p>
      <div class="reimb-form-actions">
        <button class="reimb-primary reimb-submit" type="submit">Submit request</button>
      </div>
    </form>`
}

function trackerMarkup() {
  return `
    <section class="reimb-panel reimb-tracker">
      <form class="reimb-tracker-form">
        <label class="reimb-field">
          <span>Tracking link or code</span>
          <input name="code" autocomplete="off" autocorrect="off" spellcheck="false" maxlength="512" required>
        </label>
        <button class="reimb-primary" type="submit">Check status</button>
      </form>
      <p class="reimb-track-error reimb-form-error" role="alert" hidden></p>
      <div class="reimb-track-result" aria-live="polite"></div>
    </section>`
}

function requestStatus(claim) {
  const transferred = claim.payment?.state === 'transferred'
  const testTransfer = claim.payment?.provider === 'stripe-test'
  const simulated = claim.payment?.state === 'simulated'
  const statuses = {
    reviewing: { label: 'Receipt review', description: 'The system is reading your receipt and checking the expense details.', tone: 'pending' },
    pending: { label: 'Awaiting approval', description: 'Your approver can now review your request.', tone: 'pending' },
    approved: { label: 'Approved', description: 'Your request was approved and the payout is being processed.', tone: 'positive' },
    paid: { label: transferred ? testTransfer ? 'Test transfer' : 'Transfer sent' : simulated ? 'Simulated payout' : 'Paid', description: transferred ? testTransfer ? 'Stripe recorded a test transfer.' : 'The transfer reached the connected Stripe account.' : simulated ? 'A test payout was recorded for this request.' : 'A payout was recorded for this request.', tone: 'positive' },
    rejected: { label: 'Declined', description: 'Your approver declined this request.', tone: 'negative' },
    payout_issue: { label: 'Payout needs attention', description: 'Your approver can check the payout and its status.', tone: 'negative' },
  }
  return statuses[claim.status] || statuses.pending
}

function claimMarkup(claim, settings) {
  if (!claim) return ''
  const status = requestStatus(claim)
  const amount = formatAmount(claim, settings.currency)
  const date = prettyDate(claim.expenseDate)
  return `
    <div class="reimb-claim-summary">
      <div class="reimb-claim-top">
        <div><h3>${escapeHTML(claim.merchant || 'Reimbursement request')}</h3>
          <p>${[date, claim.category].filter(Boolean).map(escapeHTML).join(' · ')}</p></div>
        ${amount ? `<strong class="reimb-claim-amount">${escapeHTML(amount)}</strong>` : ''}
      </div>
      <span class="reimb-status reimb-status-${status.tone}">${status.label}</span>
      <p>${status.description}</p>
      ${claim.status === 'rejected' && claim.decisionNote ? `<p class="reimb-decision-note">${escapeHTML(claim.decisionNote)}</p>` : ''}
    </div>`
}

function copyLink(button, input) {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(input.value)
      button.textContent = 'Copied'
    } catch {
      input.focus()
      input.select()
      button.textContent = 'Link selected'
    }
  })
}

export function renderForm(root, { settings, api, inviteCode = '', trackingToken = '', preferredTab } = {}) {
  root.innerHTML = `
    <div class="reimb-page">
      <header class="reimb-page-header">
        <h1>Request a reimbursement</h1>
        <p>${SUBMISSION_INTRODUCTION}</p>
      </header>
      <nav class="reimb-tabs" aria-label="Reimbursement portal">
        <button type="button" data-reimb-tab="submit">New request</button>
        <button type="button" data-reimb-tab="track">Track a request</button>
      </nav>
      <div class="reimb-layout">
        <div class="reimb-view reimb-submit-view">${formMarkup(settings, inviteCode)}</div>
        <div class="reimb-view reimb-track-view" hidden>${trackerMarkup()}</div>
        <aside class="reimb-help">
          <h2>After you submit</h2>
          <p>We check your receipt and send your request to a human approver.</p>
          <p>${PAYOUT_HELP[settings.mode] || PAYOUT_HELP['stripe-live']}</p>
        </aside>
      </div>
    </div>`

  const submitView = root.querySelector('.reimb-submit-view')
  const trackView = root.querySelector('.reimb-track-view')
  const heading = root.querySelector('.reimb-page-header h1')
  const introduction = root.querySelector('.reimb-page-header p')
  const help = root.querySelector('.reimb-help')
  const tabButtons = root.querySelectorAll('[data-reimb-tab]')
  const tracker = root.querySelector('.reimb-tracker-form')
  const trackError = root.querySelector('.reimb-track-error')
  const trackResult = root.querySelector('.reimb-track-result')
  const trackButton = tracker.querySelector('button')
  let lookupSequence = 0

  function switchTab(tab) {
    const tracking = tab === 'track'
    submitView.hidden = tracking
    trackView.hidden = !tracking
    help.hidden = tracking
    heading.textContent = tracking ? 'Track a reimbursement' : 'Request a reimbursement'
    introduction.textContent = tracking ? 'Use the private link or tracking code from your confirmation.' : SUBMISSION_INTRODUCTION
    for (const button of tabButtons) {
      if (button.dataset.reimbTab === tab) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    }
  }

  function setError(element, message) {
    element.textContent = message
    element.hidden = !message
  }

  async function track(token) {
    const sequence = ++lookupSequence
    setError(trackError, '')
    trackButton.disabled = true
    trackButton.textContent = 'Checking…'
    trackResult.textContent = ''
    try {
      const response = await api(`/api/track/${encodeURIComponent(token)}`)
      if (sequence !== lookupSequence) return
      const claim = response.claim || response
      trackResult.innerHTML = claimMarkup(claim, settings)
    } catch (error) {
      if (sequence === lookupSequence) setError(trackError, error.message || 'This request could not be found.')
    } finally {
      if (sequence === lookupSequence) {
        trackButton.disabled = false
        trackButton.textContent = 'Check status'
      }
    }
  }

  for (const button of tabButtons) {
    button.addEventListener('click', () => switchTab(button.dataset.reimbTab))
  }

  tracker.addEventListener('submit', event => {
    event.preventDefault()
    const token = parseTrackingCode(tracker.elements.code.value)
    if (token) track(token)
    else setError(trackError, 'Enter the tracking link or code from your confirmation.')
  })

  function showConfirmation(response) {
    const link = trackingURL(response.trackingToken)
    switchTab('submit')
    submitView.innerHTML = `
      <section class="reimb-panel reimb-confirmation">
        <div class="reimb-confirm-icon" aria-hidden="true">✓</div>
        <h2 tabindex="-1">Request submitted</h2>
        <p>Your receipt was saved. Keep this private link to check the status of your request.</p>
        ${claimMarkup(response.claim, settings)}
        <div class="reimb-link-box">
          <label class="reimb-field"><span>Private tracking link</span><input type="url" value="${escapeHTML(link)}" readonly></label>
          <button class="reimb-secondary" type="button">Copy link</button>
        </div>
        <div class="reimb-confirm-actions">
          <button class="reimb-primary" type="button">Track this request</button>
          <button class="reimb-secondary reimb-start-over" type="button">Submit another request</button>
        </div>
      </section>`
    submitView.querySelector('h2').focus()
    copyLink(submitView.querySelector('.reimb-link-box button'), submitView.querySelector('.reimb-link-box input'))
    submitView.querySelector('.reimb-primary').addEventListener('click', () => {
      tracker.elements.code.value = response.trackingToken
      switchTab('track')
      tracker.elements.code.focus()
      track(response.trackingToken)
    })
    submitView.querySelector('.reimb-start-over').addEventListener('click', () => {
      submitView.innerHTML = formMarkup(settings, inviteCode)
      wireSubmission()
      submitView.querySelector('input')?.focus()
    })
  }

  function wireSubmission() {
    const form = submitView.querySelector('form')
    if (!form) return
    const upload = form.querySelector('.reimb-upload')
    const fileInput = form.querySelector('.reimb-file-input')
    const preview = form.querySelector('.reimb-file-preview')
    const removeButton = preview.querySelector('button')
    const submitButton = form.querySelector('.reimb-submit')
    const formError = form.querySelector('.reimb-form-error')
    let receipt = null

    function chooseReceipt(files) {
      if (files.length === 0) return
      const [file] = files
      if (files.length !== 1 || (!RECEIPT_TYPES.includes(file.type) && !RECEIPT_EXTENSIONS.test(file.name))) {
        setError(formError, 'Choose one JPG, PNG or PDF receipt.')
        return
      }
      if (!file.size || file.size > MAX_RECEIPT_SIZE) {
        setError(formError, 'Choose a non-empty receipt smaller than 8 MB.')
        return
      }
      receipt = file
      upload.hidden = true
      preview.hidden = false
      preview.querySelector('strong').textContent = file.name
      preview.querySelector('small').textContent = `${new Intl.NumberFormat().format(Math.max(1, Math.round(file.size / 1024)))} KB`
      setError(formError, '')
      removeButton.focus()
    }

    upload.addEventListener('click', () => fileInput.click())
    fileInput.addEventListener('change', () => chooseReceipt(fileInput.files))
    upload.addEventListener('dragover', event => {
      event.preventDefault()
      upload.classList.add('is-dragging')
    })
    upload.addEventListener('dragleave', () => upload.classList.remove('is-dragging'))
    upload.addEventListener('drop', event => {
      event.preventDefault()
      upload.classList.remove('is-dragging')
      chooseReceipt(event.dataTransfer.files)
    })
    removeButton.addEventListener('click', () => {
      receipt = null
      fileInput.value = ''
      preview.hidden = true
      upload.hidden = false
      upload.focus()
      setError(formError, '')
    })

    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submitButton.disabled) return
      setError(formError, '')
      if (!receipt) {
        setError(formError, 'Attach a receipt to submit the request.')
        upload.focus()
        return
      }
      const body = Object.fromEntries(new FormData(form))
      for (const key of Object.keys(body)) body[key] = body[key].trim()
      if (Number(body.amount) <= 0) {
        setError(formError, 'Enter a reimbursement amount greater than zero.')
        form.elements.amount.focus()
        return
      }
      submitButton.disabled = true
      submitButton.textContent = 'Submitting…'
      const file = receipt
      try {
        body.inviteCode = inviteCode
        body.receipt = { name: file.name, data: await readReceipt(file) }
        const response = await api('/api/claims', { method: 'POST', body })
        showConfirmation(response)
      } catch (error) {
        setError(formError, error.message || 'Your request could not be submitted. Try again.')
      } finally {
        submitButton.disabled = false
        submitButton.textContent = 'Submit request'
      }
    })
  }

  wireSubmission()
  switchTab(trackingToken || preferredTab === 'track' ? 'track' : 'submit')
  if (trackingToken) {
    tracker.elements.code.value = trackingToken
    track(trackingToken)
  }
}
