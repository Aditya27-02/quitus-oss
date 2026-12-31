import assert from 'node:assert/strict'
import test from 'node:test'
import { createReviewMailer } from '../server/email.mjs'

const config = {
  apiKey: 're_test_placeholder',
  from: 'Finance <reimbursements@example.com>',
  to: 'reviewer@example.com',
  appOrigin: 'https://dashboard.example.com',
}
const claim = { claimId: 'claim_123', reference: 'CL-123' }

test('email without a configured key stays disabled', async () => {
  const mailer = createReviewMailer({ async fetchImpl() { assert.fail('Unexpected network request') } })
  assert.equal(mailer.mode, 'disabled')
  assert.equal((await mailer.send(claim)).state, 'skipped')
})

test('review email uses a stable per-claim key and links to the configured dashboard', async () => {
  const requests = []
  const mailer = createReviewMailer({
    ...config,
    async fetchImpl(url, request) {
      assert.equal(url, 'https://api.resend.com/emails')
      assert.equal(request.method, 'POST')
      requests.push(request)
      return Response.json({ id: 'email_123' })
    },
  })

  const response = await mailer.send(claim)
  await mailer.send(claim)
  await mailer.send({ ...claim, claimId: 'claim_456' })
  assert.equal(mailer.mode, 'resend')
  assert.deepEqual(response, { provider: 'resend', id: 'email_123', state: 'accepted' })
  assert.deepEqual(JSON.parse(requests[0].body), {
    from: config.from,
    to: [config.to],
    subject: 'Reimbursement ready for review',
    text: 'Claim CL-123 is ready for your review.\n\nOpen the reimbursement dashboard to make a decision.\nhttps://dashboard.example.com/?claim=claim_123',
  })
  assert.equal(requests[0].headers['Idempotency-Key'], requests[1].headers['Idempotency-Key'])
  assert.notEqual(requests[0].headers['Idempotency-Key'], requests[2].headers['Idempotency-Key'])
})

test('email send errors distinguish retryable and uncertain provider responses', async () => {
  const cases = [
    [async () => { throw new Error('socket closed') }, 'resend_connection_error', true, true],
    [async () => Response.json({ name: 'concurrent_idempotent_requests' }, { status: 409 }),
      'resend_request_in_progress', true, true],
    [async () => Response.json({ name: 'invalid_idempotent_request' }, { status: 409 }),
      'resend_idempotency_conflict', false, true],
    [async () => new Response('', { status: 429 }), 'resend_busy', true, false],
    [async () => new Response('', { status: 403 }), 'resend_access_denied', false, false],
    [async () => Response.json({}), 'resend_confirmation_invalid', true, true],
  ]
  for (const [fetchImpl, code, retryable, uncertain] of cases) {
    const mailer = createReviewMailer({ ...config, fetchImpl })
    await assert.rejects(mailer.send(claim), { code, retryable, uncertain })
  }
})
