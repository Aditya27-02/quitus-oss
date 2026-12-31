import { createHash } from 'node:crypto'

const stripeTransferUrl = 'https://api.stripe.com/v1/transfers'

export class PayoutError extends Error {
  constructor(code, message, { retryable = false, uncertain = false } = {}) {
    super(message)
    this.name = 'PayoutError'
    this.code = code
    this.retryable = retryable
    this.uncertain = uncertain
  }
}

function validatePayout({ claimId, amountMinor, currency, idempotencyKey, approvedAt }) {
  if (typeof approvedAt !== 'string' || !Number.isFinite(Date.parse(approvedAt))) {
    throw new PayoutError('approval_required', 'A recorded approval is required to issue a payout.')
  }
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new PayoutError('invalid_amount', 'The approved payout amount is invalid.')
  }
  if (typeof currency !== 'string' || !/^[a-z]{3}$/i.test(currency)) {
    throw new PayoutError('invalid_currency', 'The approved payout currency is invalid.')
  }
  if (typeof claimId !== 'string' || !claimId || claimId.length > 100) {
    throw new PayoutError('invalid_claim_id', 'The approved claim identifier is invalid.')
  }
  if (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(idempotencyKey)) {
    throw new PayoutError('invalid_idempotency_key', 'The approved payout identifier is invalid.')
  }
}

function stripeFailure(status, error) {
  if (error?.code === 'idempotency_key_in_use' || status === 409) {
    return new PayoutError('stripe_request_in_progress',
      'Stripe is still processing a request for this payout.', { retryable: true, uncertain: true })
  }
  if (error?.type === 'idempotency_error') {
    return new PayoutError('stripe_idempotency_conflict',
      'Stripe reported conflicting details for this payout. Check the provider record.',
      { uncertain: true })
  }
  if (status === 408 || status >= 500) {
    return new PayoutError('stripe_outcome_unknown',
      'Stripe could not confirm whether the transfer was created.', { retryable: true, uncertain: true })
  }
  if (status === 429 || error?.code === 'lock_timeout') {
    return new PayoutError('stripe_busy', 'Stripe is busy. Retry the existing payout.',
      { retryable: true })
  }
  if (status === 401 || status === 403) {
    return new PayoutError('stripe_access_denied', 'Check the Stripe key and its transfer permissions.')
  }
  if (error?.code === 'balance_insufficient') {
    return new PayoutError('stripe_balance_insufficient',
      'The platform Stripe balance is insufficient. Add funds before retrying.', { retryable: true })
  }
  return new PayoutError('stripe_transfer_rejected',
    'Stripe rejected the transfer. Check the connected account and platform configuration.')
}

export function createPayoutProvider({ mode = 'simulation', secretKey, fetchImpl = fetch } = {}) {
  if (mode === 'simulation') {
    return {
      mode,
      async pay(payout) {
        validatePayout(payout)
        const reference = createHash('sha256').update(payout.idempotencyKey).digest('hex')
        return { provider: mode, id: `sim_${reference.slice(0, 24)}`, state: 'simulated' }
      },
    }
  }

  if (mode !== 'stripe-test' && mode !== 'stripe-live') {
    throw new Error('Unknown payout mode.')
  }
  const live = mode === 'stripe-live'
  const keyPattern = live ? /^(sk|rk)_live_\S+$/ : /^(sk|rk)_test_\S+$/
  if (typeof secretKey !== 'string' || !keyPattern.test(secretKey)) {
    throw new Error(`Provide a Stripe ${live ? 'live' : 'test'} secret key for the configured payout mode.`)
  }

  return {
    mode,
    async pay(payout) {
      validatePayout(payout)
      const { claimId, amountMinor, currency, destinationId, idempotencyKey } = payout
      if (typeof destinationId !== 'string' || !/^acct_[A-Za-z0-9]+$/.test(destinationId)) {
        throw new PayoutError('destination_required', 'Configure a Stripe connected account for this claimant.')
      }
      const stripeCurrency = currency.toLowerCase()
      let response
      try {
        response = await fetchImpl(stripeTransferUrl, {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${secretKey}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Idempotency-Key': idempotencyKey,
          },
          body: new URLSearchParams({
            amount: String(amountMinor),
            currency: stripeCurrency,
            destination: destinationId,
            'metadata[claim_id]': claimId,
          }),
          signal: AbortSignal.timeout(12_000),
        })
      } catch {
        throw new PayoutError('stripe_connection_error',
          'The connection ended before Stripe confirmed the transfer.', { retryable: true, uncertain: true })
      }

      const body = await response.json().catch(() => null)
      if (!response.ok) {
        throw stripeFailure(response.status, body?.error)
      }
      if (body?.object !== 'transfer' || typeof body.id !== 'string' || !/^tr_[A-Za-z0-9]+$/.test(body.id)
        || body.amount !== amountMinor || body.currency !== stripeCurrency
        || body.destination !== destinationId || body.livemode !== live) {
        throw new PayoutError('stripe_confirmation_invalid',
          'Stripe returned a transfer that could not be verified. Check the provider record.',
          { uncertain: true })
      }
      return { provider: mode, id: body.id, state: 'transferred' }
    },
  }
}
