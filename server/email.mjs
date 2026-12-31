import { createHash } from 'node:crypto'

const resendUrl = 'https://api.resend.com/emails'
const emailAddress = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

export class ReviewEmailError extends Error {
  constructor(code, message, { retryable = false, uncertain = false } = {}) {
    super(message)
    this.name = 'ReviewEmailError'
    this.code = code
    this.retryable = retryable
    this.uncertain = uncertain
  }
}

function resendFailure(status, errorName) {
  if (errorName === 'concurrent_idempotent_requests') {
    return new ReviewEmailError('resend_request_in_progress', 'Resend is still processing this email.',
      { retryable: true, uncertain: true })
  }
  if (status === 409) {
    return new ReviewEmailError('resend_idempotency_conflict',
      'Resend reported a conflict for this email.', { uncertain: true })
  }
  if (status === 408 || status >= 500) {
    return new ReviewEmailError('resend_outcome_unknown', 'Resend could not confirm acceptance of this email.',
      { retryable: true, uncertain: true })
  }
  if (status === 429) {
    return new ReviewEmailError('resend_busy', 'Resend reached its send limit.', { retryable: true })
  }
  if (status === 401 || status === 403) {
    return new ReviewEmailError('resend_access_denied', 'Check the Resend key and verified sender domain.')
  }
  return new ReviewEmailError('resend_email_rejected', 'Resend rejected this email. Check the sender settings.')
}

export function createReviewMailer({ apiKey, from, to, appOrigin, fetchImpl = fetch } = {}) {
  if (!apiKey) {
    return { mode: 'disabled', async send() { return { provider: 'disabled', state: 'skipped' } } }
  }

  const namedSender = typeof from === 'string' && from.match(/^[^<>\r\n]+ <([^<>\r\n]+)>$/)
  if (typeof from !== 'string' || !emailAddress.test(namedSender ? namedSender[1] : from)) {
    throw new Error('Configure a verified Resend sender email address.')
  }
  if (typeof to !== 'string' || !emailAddress.test(to)) {
    throw new Error('Configure a review recipient email address.')
  }

  const origin = URL.parse(appOrigin)
  if (!origin || !['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) {
    throw new Error('Configure the reimbursement dashboard origin for review email links.')
  }

  return {
    mode: 'resend',
    async send({ claimId, reference }) {
      if (typeof claimId !== 'string' || !claimId || claimId.length > 100
        || typeof reference !== 'string' || !/^[\w -]{1,80}$/.test(reference)) {
        throw new ReviewEmailError('invalid_claim', 'The claim identifier or reference is invalid.')
      }

      const dashboard = new URL('/', origin)
      dashboard.searchParams.set('claim', claimId)
      const key = createHash('sha256').update(claimId).digest('hex')
      let response
      try {
        response = await fetchImpl(resendUrl, {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `reimbursement-review/${key}`,
          },
          body: JSON.stringify({
            from,
            to: [to],
            subject: 'Reimbursement ready for review',
            text: `Claim ${reference} is ready for your review.\n\nOpen the reimbursement dashboard to make a decision.\n${dashboard.href}`,
          }),
          signal: AbortSignal.timeout(10_000),
        })
      } catch {
        throw new ReviewEmailError('resend_connection_error',
          'The connection ended before Resend confirmed acceptance of this email.',
          { retryable: true, uncertain: true })
      }

      const body = await response.json().catch(() => null)
      if (!response.ok) {
        throw resendFailure(response.status, body?.name)
      }
      if (typeof body?.id !== 'string' || !/^[a-z\d_-]{1,100}$/i.test(body.id)) {
        throw new ReviewEmailError('resend_confirmation_invalid',
          'Resend returned an invalid acceptance response.', { retryable: true, uncertain: true })
      }
      return { provider: 'resend', id: body.id, state: 'accepted' }
    },
  }
}
