import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const application = fileURLToPath(new URL('../server/app.mjs', import.meta.url));
const reviewerKey = 'reimbursements-test-reviewer-key';
const hasPdfReader = !spawnSync('pdftotext', ['-v']).error;

function environment(directory, key = reviewerKey) {
  return {
    PATH: process.env.PATH,
    DEMO_MODE: '0',
    DATA_DIR: directory,
    HOST: '127.0.0.1',
    PORT: '0',
    PAYOUT_MODE: 'simulation',
    REVIEWER_ACCESS_KEY: key,
    CATEGORIES: 'Meals',
  };
}

function launch(directory, { preload, env } = {}) {
  const args = preload ? ['--import', pathToFileURL(preload).href, application] : [application];
  const child = spawn(process.execPath, args, {
    env: { ...environment(directory), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = once(child, 'close');
  const ready = new Promise((resolve, reject) => {
    let stdout = '';
    const timeout = setTimeout(() => reject(new Error(`Server did not start. ${stderr}`)), 5000);
    child.stdout.on('data', chunk => {
      stdout += chunk;
      const address = /Quitus listening on (\d+)/.exec(stdout);
      if (!address) return;
      clearTimeout(timeout);
      resolve(`http://127.0.0.1:${address[1]}`);
    });
    closed.then(([code]) => {
      clearTimeout(timeout);
      reject(new Error(`Server stopped with code ${code}. ${stderr}`));
    }, error => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  return {
    ready,
    async close() {
      child.kill();
      await closed;
    },
  };
}

function requestFrom(origin) {
  return (path, { body, cookie } = {}) => fetch(`${origin}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json', Origin: origin }),
      ...(cookie && { Cookie: cookie }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
}

async function readStatus(response, status) {
  const content = await response.json();
  assert.equal(response.status, status, JSON.stringify(content));
  return content;
}

async function waitForClaim(request, path, cookie, status, eventLabel) {
  const deadline = Date.now() + 18_000;
  let claim;
  do {
    ({ claim } = await readStatus(await request(path, { cookie }), 200));
    if (claim.status === status && (!eventLabel || claim.events.some(({ label }) => label === eventLabel))) return claim;
    await delay(40);
  } while (Date.now() < deadline);
  const expected = eventLabel ? `${status} with event “${eventLabel}”` : status;
  assert.fail(`Claim ${path} never reached ${expected}. Last status was ${claim.status}.`);
}

function syntheticReceipt() {
  const contents = 'BT /F1 16 Tf 40 680 Td 24 TL (June Coffee) Tj T* (Date: 11/05/2026) Tj T* (Grand total USD $48.75) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let document = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(Buffer.byteLength(document)).padStart(10, '0')} 00000 n \n`);
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(document);
  document += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(document);
}

test('requires a reviewer key with at least 20 characters outside demo mode', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'reimbursements-key-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const key of ['', 'a'.repeat(19)]) {
    const result = spawnSync(process.execPath, [application], {
      env: environment(directory, key), encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Set REVIEWER_ACCESS_KEY.*20 or more characters/);
  }
});

test('saves and reviews an invited claim, gates payouts on approval, and preserves decisions across restart', { timeout: 50_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'reimbursements-workflow-'));
  let server;
  t.after(async () => {
    try { await server?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  server = launch(directory);
  const origin = await server.ready;
  let request = requestFrom(origin);
  await readStatus(await request('/api/claims'), 401);
  await readStatus(await request('/api/invites'), 401);
  await readStatus(await request('/api/login', { body: { accessKey: 'wrong' } }), 401);
  const login = await request('/api/login', { body: { accessKey: reviewerKey } });
  const setCookie = login.headers.get('set-cookie');
  await readStatus(login, 200);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookie = setCookie.split(';', 1)[0];

  const employee = { name: 'Test Employee', email: 'employee@example.test' };
  const { invite, path } = await readStatus(await request('/api/invites', { cookie, body: employee }), 201);
  const inviteCode = new URL(path, origin).searchParams.get('invite');
  assert.ok(inviteCode);
  const settings = await readStatus(await request(`/api/settings?invite=${inviteCode}`), 200);
  assert.equal(settings.reviewer, false);
  assert.deepEqual(settings.invite, employee);
  const { invites } = await readStatus(await request('/api/invites', { cookie }), 200);
  assert.equal(invites[0].id, invite.id);
  assert.equal(JSON.stringify(invites).includes(inviteCode), false);

  const receipt = syntheticReceipt();
  const expense = {
    merchant: 'June Coffee', amount: '48.75', category: 'Meals', expenseDate: '2026-11-05',
    description: 'Lunch with the community outreach volunteers.',
    receipt: { name: 'lunch.pdf', data: receipt.toString('base64') },
  };
  await readStatus(await request('/api/claims', { body: expense }), 403);
  const submit = async (overrides = {}) => {
    const body = { ...expense, inviteCode, ...overrides };
    return readStatus(await request('/api/claims', { body }), 201);
  };
  const original = await submit();
  assert.equal(original.claim.name, employee.name);
  const track = `/api/track/${original.trackingToken}`;
  await waitForClaim(request, track, undefined, 'pending');
  const { claims } = await readStatus(await request('/api/claims', { cookie }), 200);
  assert.equal(claims.length, 1);
  const claimPath = `/api/claims/${claims[0].id}`;
  const { claim: pending } = await readStatus(await request(claimPath, { cookie }), 200);
  assert.equal(pending.payment, null);
  assert.equal(pending.email, employee.email);
  assert.ok(pending.events.some(({ label }) => label === 'Human review requested'));
  if (hasPdfReader) {
    assert.equal(pending.review.recommendation, 'ready');
    assert.equal(pending.review.extracted.totalMinor, 4875);
  }
  await readStatus(await request(`${claimPath}/receipt`), 401);
  await readStatus(await request(`${claimPath}/decision`, { body: { decision: 'approve' } }), 401);
  const download = await request(`${claimPath}/receipt`, { cookie });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), receipt);
  assert.equal((await readdir(join(directory, 'receipts'))).length, 1);

  const approve = () => request(`${claimPath}/decision`, { cookie, body: { decision: 'approve' } });
  const concurrent = await Promise.all([approve(), approve()]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  await Promise.all(concurrent.map(response => response.json()));
  const paid = await waitForClaim(request, claimPath, cookie, 'paid');
  assert.equal(paid.payment.state, 'simulated');
  assert.match(paid.payment.id, /^sim_/);
  assert.equal(paid.events.filter(({ label }) => label === 'Approved by reviewer').length, 1);
  assert.equal(paid.events.filter(({ label }) => label === 'Simulated payout completed').length, 1);
  await readStatus(await approve(), 409);
  const paidTracking = await waitForClaim(request, track, undefined, 'paid');
  assert.deepEqual(paidTracking.payment, { state: 'simulated', provider: 'simulation' });
  assert.equal(paidTracking.email, undefined);
  assert.equal(paidTracking.receipt, undefined);

  const duplicate = await submit({ amount: '58.75' });
  const duplicateTrack = `/api/track/${duplicate.trackingToken}`;
  await waitForClaim(request, duplicateTrack, undefined, 'pending');
  const queue = await readStatus(await request('/api/claims', { cookie }), 200);
  const match = queue.claims.find(claim => claim.reference === duplicate.claim.reference);
  const { claim: flagged } = await readStatus(await request(`/api/claims/${match.id}`, { cookie }), 200);
  assert.equal(flagged.review.recommendation, 'needs_review');
  assert.ok(flagged.review.checks.some(({ label, status }) => label === 'Duplicate receipt' && status === 'flag'));
  const declined = await readStatus(await request(`/api/claims/${flagged.id}/decision`, {
    cookie, body: { decision: 'reject', note: 'Duplicate receipt.' },
  }), 200);
  assert.equal(declined.claim.status, 'rejected');
  assert.equal(declined.claim.payment, null);

  await readStatus(await request(`/api/invites/${invite.id}/revoke`, { cookie, body: {} }), 200);
  await readStatus(await request('/api/claims', { body: { ...expense, inviteCode } }), 403);
  await server.close();
  server = launch(directory);
  request = requestFrom(await server.ready);
  const reopened = await waitForClaim(request, claimPath, cookie, 'paid');
  assert.equal(reopened.payment.id, paid.payment.id);
  assert.deepEqual(reopened.events, paid.events);
  const rejected = await waitForClaim(request, duplicateTrack, undefined, 'rejected');
  assert.equal(rejected.payment, null);
  assert.ok(rejected.events.some(({ label }) => label === 'Declined by reviewer'));
  assert.equal(rejected.decisionNote, 'Duplicate receipt.');
});

test('email outbox sends one private review alert per claim and does not resend after restart', { timeout: 50_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'reimbursements-email-'));
  let server;
  t.after(async () => {
    try { await server?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });

  const preload = join(directory, 'mock-resend.mjs');
  const requestsFile = join(directory, 'email-requests.jsonl');
  await writeFile(preload, `
    import { appendFile } from 'node:fs/promises';
    globalThis.fetch = async (url, options) => {
      if (String(url) !== 'https://api.resend.com/emails') throw new Error('Unexpected outbound request.');
      const request = {
        method: options.method,
        idempotencyKey: new Headers(options.headers).get('idempotency-key'),
        message: JSON.parse(options.body),
      };
      await appendFile(process.env.TEST_EMAIL_REQUESTS, JSON.stringify(request) + '\\n');
      return Response.json({ id: 'accepted_test_email' });
    };
  `);
  const options = {
    preload,
    env: {
      TEST_EMAIL_REQUESTS: requestsFile,
      APP_ORIGIN: 'https://reimbursements.example.test',
      RESEND_API_KEY: 're_test_fake_key',
      RESEND_FROM: 'Reimbursements <sender@example.test>',
      REVIEW_ALERT_EMAIL: 'approver@example.test',
    },
  };
  const recordedRequests = async () => (await readFile(requestsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  server = launch(directory, options);
  let request = requestFrom(await server.ready);
  const login = await request('/api/login', { body: { accessKey: reviewerKey } });
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  await readStatus(login, 200);
  const employee = { name: 'Private Submitter', email: 'submitter@example.test' };
  const { path } = await readStatus(await request('/api/invites', { cookie, body: employee }), 201);
  const expense = {
    inviteCode: new URL(path, options.env.APP_ORIGIN).searchParams.get('invite'),
    merchant: 'June Coffee', amount: '48.75', category: 'Meals', expenseDate: '2026-11-05',
    description: 'Private business purpose marker.',
    receipt: { name: 'private-upload.pdf', data: syntheticReceipt().toString('base64') },
  };

  const acceptedEvent = 'Review email accepted by sender';
  async function submitAndWaitForEmail() {
    const submission = await readStatus(await request('/api/claims', { body: expense }), 201);
    const { claims } = await readStatus(await request('/api/claims', { cookie }), 200);
    const match = claims.find(({ reference }) => reference === submission.claim.reference);
    const claim = await waitForClaim(request, `/api/claims/${match.id}`, cookie, 'pending', acceptedEvent);
    return { claim, trackingToken: submission.trackingToken };
  }

  const first = await submitAndWaitForEmail();
  const sent = await recordedRequests();
  assert.equal(sent.length, 1);
  const [{ method, idempotencyKey, message }] = sent;
  assert.equal(method, 'POST');
  assert.match(idempotencyKey, /^reimbursement-review\/[a-f0-9]{64}$/);
  assert.equal(message.from, options.env.RESEND_FROM);
  assert.deepEqual(message.to, [options.env.REVIEW_ALERT_EMAIL]);
  assert.ok(message.text.includes(first.claim.reference));
  assert.ok(message.text.includes(`${options.env.APP_ORIGIN}/?claim=${first.claim.id}`));
  assert.equal(message.attachments, undefined);
  const payload = JSON.stringify(message);
  for (const privateValue of [employee.name, employee.email, expense.merchant, expense.description,
    expense.receipt.name, expense.receipt.data, first.trackingToken]) {
    assert.equal(payload.includes(privateValue), false);
  }

  await server.close();
  server = launch(directory, options);
  request = requestFrom(await server.ready);
  const second = await submitAndWaitForEmail();
  const afterRestart = await recordedRequests();
  assert.equal(afterRestart.length, 2);
  assert.deepEqual(afterRestart[0], sent[0]);
  assert.notEqual(afterRestart[1].idempotencyKey, idempotencyKey);
  assert.ok(afterRestart[1].message.text.includes(second.claim.reference));
  const { claim: reopened } = await readStatus(await request(`/api/claims/${first.claim.id}`, { cookie }), 200);
  assert.equal(reopened.events.filter(({ label }) => label === acceptedEvent).length, 1);
});
