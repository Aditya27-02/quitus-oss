import assert from 'node:assert/strict'
import test from 'node:test'
import { createPayoutProvider } from '../server/payout.mjs'

const payout = {
  claimId: 'claim_001',
  amountMinor: 4750,
  currency: 'USD',
  destinationId: 'acct_Example001',
  idempotencyKey: 'claim_001_approved',
  approvedAt: '2026-12-07T22:00:00Z',
}

const transfer = {
  object: 'transfer',
  id: 'tr_Example001',
  amount: 4750,
  currency: 'usd',
  destination: 'acct_Example001',
  livemode: false,
}

test('simulation requires approval and returns one stable reference per payout key', async () => {
  const provider = createPayoutProvider()
  const result = await provider.pay(payout)
  assert.match(result.id, /^sim_[a-f0-9]{24}$/)
  assert.deepEqual(result, { provider: 'simulation', id: result.id, state: 'simulated' })
  assert.deepEqual(await provider.pay(payout), result)
  assert.notEqual((await provider.pay({ ...payout, idempotencyKey: 'different' })).id, result.id)
  await assert.rejects(provider.pay({ ...payout, approvedAt: undefined }), { code: 'approval_required' })
})

test('Stripe uses the exact approved destination, amount and idempotency key', async () => {
  const provider = createPayoutProvider({
    mode: 'stripe-test',
    secretKey: 'sk_test_placeholder',
    async fetchImpl(url, request) {
      assert.equal(url, 'https://api.stripe.com/v1/transfers')
      assert.equal(request.method, 'POST')
      assert.equal(request.headers['Idempotency-Key'], payout.idempotencyKey)
      assert.deepEqual(Object.fromEntries(request.body), {
        amount: '4750',
        currency: 'usd',
        destination: 'acct_Example001',
        'metadata[claim_id]': 'claim_001',
      })
      return Response.json(transfer)
    },
  })
  assert.deepEqual(await provider.pay(payout), {
    provider: 'stripe-test',
    id: 'tr_Example001',
    state: 'transferred',
  })
})

test('Stripe rejects a missing destination before contacting the provider', async () => {
  const provider = createPayoutProvider({
    mode: 'stripe-test',
    secretKey: 'sk_test_placeholder',
    async fetchImpl() {
      assert.fail('Payout without a connected account must never contact Stripe')
    },
  })
  await assert.rejects(provider.pay({ ...payout, destinationId: 'claimant@example.com' }), {
    code: 'destination_required',
    uncertain: false,
  })
})

test('Stripe modes require the matching secret key type', () => {
  assert.throws(() => createPayoutProvider({ mode: 'stripe-test', secretKey: 'sk_live_placeholder' }),
    /Stripe test secret key/)
  assert.throws(() => createPayoutProvider({ mode: 'stripe-live', secretKey: 'sk_test_placeholder' }),
    /Stripe live secret key/)
})

test('Stripe distinguishes uncertain outcomes from request rejections', async () => {
  const cases = [
    [async () => { throw new Error('connection interrupted') }, 'stripe_connection_error', true, true],
    [async () => new Response('', { status: 503 }), 'stripe_outcome_unknown', true, true],
    [async () => new Response('', { status: 401 }), 'stripe_access_denied', false, false],
    [async () => new Response('', { status: 429 }), 'stripe_busy', true, false],
    [async () => Response.json({ ...transfer, amount: 4800 }), 'stripe_confirmation_invalid', false, true],
    [async () => Response.json({ error: { type: 'idempotency_error' } }, { status: 400 }),
      'stripe_idempotency_conflict', false, true],
  ]

  for (const [fetchImpl, code, retryable, uncertain] of cases) {
    const provider = createPayoutProvider({ mode: 'stripe-test', secretKey: 'sk_test_placeholder', fetchImpl })
    await assert.rejects(provider.pay(payout), { code, retryable, uncertain })
  }
})
