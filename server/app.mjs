import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { openStore } from './store.mjs';
import { saveReceipt, reviewReceipt } from './receipt.mjs';
import { createPayoutProvider } from './payout.mjs';
import { createReviewMailer } from './email.mjs';
import { seedDemo } from './demo.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));
const demo = process.env.DEMO_MODE === '1';
const mode = process.env.PAYOUT_MODE || 'simulation';
const accessKey = process.env.REVIEWER_ACCESS_KEY || '';
const appOrigin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : '';
const demoOrigin = appOrigin ? new URL(appOrigin) : null;
const port = Number(process.env.PORT || 3000);
const dataDirectory = resolve(process.env.DATA_DIR || resolve(here, '.var', demo ? 'demo' : 'live'));
const receiptDirectory = resolve(dataDirectory, 'receipts');
const orgName = process.env.ORG_NAME?.trim() || 'Reimbursements';
const currency = 'USD';
const categories = (process.env.CATEGORIES || 'Travel & transit,Meals & hospitality,Office & supplies,Software & subscriptions,Professional development,Other').split(',').map(c => c.trim()).filter(Boolean);
const limitMinor = process.env.REVIEW_LIMIT_MINOR ? Number(process.env.REVIEW_LIMIT_MINOR) : demo ? 50000 : null;
const inviteRequired = true;
const recipients = new Map(Object.entries(JSON.parse(process.env.PAYOUT_RECIPIENTS_JSON || '{}')).map(([email, id]) => [email.toLowerCase(), id]));
const policy = { currency, categories, limitMinor };
const alertEmail = process.env.REVIEW_ALERT_EMAIL || '';

if (demo && mode !== 'simulation') throw new Error('Demo mode requires simulated payouts.');
if (!demo && accessKey.length < 20) throw new Error('Set REVIEWER_ACCESS_KEY to a private random string of 20 or more characters.');
if (limitMinor !== null && (!Number.isSafeInteger(limitMinor) || limitMinor < 1)) throw new Error('REVIEW_LIMIT_MINOR must be a positive integer.');
if (mode !== 'simulation' && (!appOrigin || !appOrigin.startsWith('https:'))) throw new Error('Stripe modes require an HTTPS APP_ORIGIN.');
const provider = createPayoutProvider({ mode, secretKey: process.env.STRIPE_SECRET_KEY });
const credentialFingerprint = mode === 'simulation' ? null : createHash('sha256').update(process.env.STRIPE_SECRET_KEY).digest('hex');
if (!demo && process.env.RESEND_API_KEY && !appOrigin.startsWith('https:')) throw new Error('Review email requires an HTTPS APP_ORIGIN.');
const mailer = createReviewMailer({ apiKey: demo ? undefined : process.env.RESEND_API_KEY, from: process.env.RESEND_FROM, to: alertEmail, appOrigin });
await mkdir(receiptDirectory, { recursive: true, mode: 0o700 });
const store = openStore(dataDirectory);
const activeReviews = new Set();
const waitingReviews = new Set();
const activePayouts = new Set();
const activeEmails = new Set();
const loginFailures = new Map();
const sessionName = 'clearing_session';
const sessionMaxAge = 60 * 60 * 8;
const retryWindowMs = 23 * 60 * 60 * 1000;

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}
function equal(a, b) {
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}
function sign(payload) {
  return createHmac('sha256', accessKey).update(payload).digest('base64url');
}
function sessionCookie(req, value, age) {
  const secure = req.socket.encrypted || appOrigin.startsWith('https:') || req.headers['x-forwarded-proto'] === 'https';
  return `${sessionName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
}
function signedIn(req) {
  if (demo) return true;
  const value = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(`${sessionName}=`))?.slice(sessionName.length + 1) || '';
  const [expiry, nonce, mac, ...extra] = value.split('.');
  return extra.length === 0 && /^\d{10}$/.test(expiry) && Number(expiry) > Date.now() / 1000 && /^[a-f0-9]{32}$/.test(nonce || '') && typeof mac === 'string' && equal(mac, sign(`${expiry}.${nonce}`));
}
function requireReviewer(req) {
  if (!signedIn(req)) throw problem(401, 'Sign in as a reviewer to continue.');
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!origin) return !req.headers['sec-fetch-site'];
  try {
    const parsed = new URL(origin);
    return parsed.origin === appOrigin || (parsed.host === req.headers.host && ['https:', 'http:'].includes(parsed.protocol));
  } catch { return false; }
}
function json(res, status, value, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(value));
}
async function readJson(req, max = 12 * 1024 * 1024) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw problem(415, 'Send JSON for this request.');
  if (Number(req.headers['content-length']) > max) throw problem(413, 'This upload is too large.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > max) throw problem(413, 'This upload is too large.');
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw problem(400, 'The request could not be read.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw problem(400, 'The request could not be read.');
  return value;
}
function field(value, label, maximum, optional = false) {
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.trim().length > maximum) throw problem(400, `${label} must be ${optional ? 'at most' : 'between 1 and'} ${maximum} characters.`);
  return value.trim();
}
function checkEmail(value) {
  const email = field(value, 'Email', 160).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw problem(400, 'Enter a valid email address.');
  return email;
}
function amountInCents(value) {
  const raw = field(value, 'Amount', 12);
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(raw)) throw problem(400, 'Enter an amount with up to two decimal places.');
  const [whole, fraction = ''] = raw.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (cents < 1) throw problem(400, 'Enter an amount greater than zero.');
  return cents;
}
function expenseDate(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === value) return value;
  }
  throw problem(400, 'Enter a valid expense date.');
}
function event(label, note = '', at = new Date().toISOString()) { return { label, at, ...(note && { note }) }; }
function reviewerClaim(claim) {
  if (!claim) return null;
  const { receiptSha256, receipt, payment, reviewEmail, ...visible } = claim;
  const safeReceipt = receipt && { originalName: receipt.originalName, mime: receipt.mime, bytes: receipt.bytes };
  let safePayment = null;
  if (payment) {
    const { destinationId, idempotencyKey, firstAttemptAt, attempts, credentialFingerprint, ...value } = payment;
    safePayment = { ...value, retryable: Boolean(value.retryable && Date.now() - Date.parse(firstAttemptAt) < retryWindowMs && value.provider === mode) };
  }
  return { ...visible, receipt: safeReceipt, payment: safePayment };
}
function queueClaim(claim) {
  const { receipt, review, events, description, ...summary } = reviewerClaim(claim);
  return { ...summary, review: review && { recommendation: review.recommendation, summary: review.summary } };
}
function trackedClaim(claim) {
  if (!claim) return null;
  const { reference, merchant, name, amountMinor, currency, category, expenseDate, status, submittedAt, payment, events } = claim;
  const decisionNote = status === 'rejected' ? events.findLast(e => e.label === 'Declined by reviewer')?.note : undefined;
  return { reference, merchant, name, amountMinor, currency, category, expenseDate, status, submittedAt, decisionNote, payment: payment && { state: payment.state, provider: payment.provider }, events: events.filter(e => ['Claim submitted', 'Human review requested', 'Approved by reviewer', 'Declined by reviewer', 'Simulated payout completed', 'Stripe balance transfer completed', 'Payout needs attention'].includes(e.label)).map(({ label, at }) => ({ label, at })) };
}
function scheduleReview(id) {
  if (activeReviews.has(id)) return;
  if (activeReviews.size >= 2) { waitingReviews.add(id); return; }
  activeReviews.add(id);
  setImmediate(async () => {
    try {
      const claim = store.getClaim(id);
      if (!claim || claim.status !== 'reviewing') return;
      let review;
      try {
        review = await reviewReceipt({ directory: receiptDirectory, receipt: claim.receipt, claim, duplicate: store.hasReceipt(claim.receipt.sha256, id), policy });
      } catch (error) {
        console.error('Receipt review failed', id, error.message);
        review = { recommendation: 'needs_review', summary: 'The receipt could not be read automatically.', extracted: { merchant: null, totalMinor: null, date: null, currency: null, text: '' }, checks: [{ label: 'Receipt reading', detail: 'Compare the saved receipt with the claim.', status: 'flag' }] };
      }
      store.updateClaim(id, current => {
        if (current.status !== 'reviewing') return;
        return { ...current, review, status: 'pending', reviewEmail: mailer.mode === 'resend' ? { state: 'queued', attempts: 0 } : null, events: [...current.events, event('Receipt reviewed', review.summary), event('Human review requested')] };
      });
      if (mailer.mode === 'resend') setImmediate(() => dispatchEmail(id));
    } catch (error) { console.error('Could not save receipt review', id, error.message); }
    finally {
      activeReviews.delete(id);
      const next = waitingReviews.values().next().value;
      if (next) { waitingReviews.delete(next); scheduleReview(next); }
    }
  });
}
async function dispatchEmail(id) {
  if (activeEmails.has(id)) return;
  activeEmails.add(id);
  try {
    let attempt = null;
    const current = store.updateClaim(id, claim => {
      const email = claim.reviewEmail;
      if (!email || email.state !== 'queued') return;
      if (claim.status !== 'pending') return { ...claim, reviewEmail: { ...email, state: 'skipped' } };
      if (email.nextAt && Date.now() < email.nextAt) return;
      if (email.firstAttemptAt && Date.now() - email.firstAttemptAt >= retryWindowMs) return { ...claim, reviewEmail: { ...email, state: 'failed' } };
      attempt = { ...email, firstAttemptAt: email.firstAttemptAt || Date.now(), attempts: email.attempts + 1 };
      return { ...claim, reviewEmail: attempt };
    });
    if (!attempt || !current) return;
    let outcome;
    try { outcome = await mailer.send({ claimId: id, reference: current.reference }); }
    catch (error) {
      const retryable = error.retryable && attempt.attempts < 5;
      outcome = { state: retryable ? 'queued' : 'failed', nextAt: retryable ? Date.now() + 15_000 * 2 ** attempt.attempts : null };
      if (!retryable) console.error('Review email could not be accepted', id, error.code || 'unknown');
    }
    store.updateClaim(id, claim => {
      if (claim.reviewEmail?.state !== 'queued' || claim.reviewEmail.attempts !== attempt.attempts) return;
      const events = outcome.state === 'accepted' ? [...claim.events, event('Review email accepted by sender')] : outcome.state === 'failed' ? [...claim.events, event('Review email needs attention')] : claim.events;
      return { ...claim, reviewEmail: { ...attempt, ...outcome }, events };
    });
  } catch (error) { console.error('Could not save review email state', id, error.message); }
  finally { activeEmails.delete(id); }
}
async function newClaim(body) {
  const inviteCode = typeof body.inviteCode === 'string' && body.inviteCode.trim() ? field(body.inviteCode, 'Invite code', 100) : '';
  const invite = inviteCode ? store.getInvite(inviteCode) : null;
  if ((inviteRequired || inviteCode) && !invite) throw problem(403, 'This invitation is missing or has been revoked. Ask your reviewer for a current link.');
  const name = invite?.name || field(body.name, 'Name', 100);
  const email = invite?.email || checkEmail(body.email);
  const merchant = field(body.merchant, 'Merchant', 120);
  const amountMinor = amountInCents(body.amount);
  const date = expenseDate(body.expenseDate);
  const category = field(body.category, 'Category', 100);
  if (!categories.includes(category)) throw problem(400, 'Choose a listed expense category.');
  const description = field(body.description, 'Business purpose', 2000);
  if (!body.receipt || typeof body.receipt.data !== 'string') throw problem(400, 'Attach a receipt.');
  const encoded = body.receipt.data;
  if (encoded.length > Math.ceil(8 * 1024 * 1024 / 3) * 4) throw problem(413, 'Attach a file of 8 MB or less.');
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw problem(400, 'The receipt upload could not be read.');
  const receipt = await saveReceipt({ directory: receiptDirectory, filename: field(body.receipt.name, 'Filename', 240), data: Buffer.from(encoded, 'base64') });
  const submittedAt = new Date().toISOString();
  const id = randomUUID();
  const trackingToken = randomBytes(32).toString('base64url');
  const claim = { id, reference: `CL-${randomBytes(4).toString('hex').toUpperCase()}`, name, email, merchant, amountMinor, currency, category, expenseDate: date, description, status: 'reviewing', submittedAt, receipt, review: null, payment: null, events: [event('Claim submitted', '', submittedAt)] };
  try { store.addClaim(claim, trackingToken, inviteCode || undefined); }
  catch (error) {
    try { await unlink(resolve(receiptDirectory, receipt.storedName)); } catch (cleanupError) { console.error('Could not remove an unclaimed receipt', cleanupError.code); }
    if (error.code === 'INVALID_INVITE') throw problem(403, 'This invitation has been revoked.');
    throw error;
  }
  scheduleReview(id);
  return { claim: trackedClaim(claim), trackingToken };
}
async function dispatchPayout(id) {
  if (activePayouts.has(id)) return store.getClaim(id);
  activePayouts.add(id);
  try {
    const claim = store.updateClaim(id, current => {
      if (current.status !== 'approved') return;
      const payment = current.payment;
      if (payment.provider !== mode || (mode !== 'simulation' && payment.credentialFingerprint !== credentialFingerprint)) return { ...current, status: 'payout_issue', payment: { ...payment, state: payment.firstAttemptAt ? 'unknown' : 'failed', retryable: false, error: 'The payout configuration changed after approval. Reconcile the original payout before taking further action.' }, events: [...current.events, event('Payout needs attention')] };
      if (payment.firstAttemptAt && Date.now() - Date.parse(payment.firstAttemptAt) >= retryWindowMs) return { ...current, status: 'payout_issue', payment: { ...payment, state: 'unknown', retryable: false, error: 'The safe retry window has expired. Check the payout provider for the original transfer.' }, events: [...current.events, event('Payout needs attention')] };
      return { ...current, payment: { ...payment, firstAttemptAt: payment.firstAttemptAt || new Date().toISOString(), attempts: (payment.attempts || 0) + 1 } };
    });
    if (!claim || claim.status !== 'approved') return claim;
    const { payment } = claim;
    let result;
    try {
      result = await provider.pay({ claimId: id, amountMinor: claim.amountMinor, currency: claim.currency, destinationId: payment.destinationId, idempotencyKey: payment.idempotencyKey, approvedAt: payment.approvedAt });
    } catch (error) {
      return store.updateClaim(id, current => {
        if (current.status !== 'approved' || current.payment.attempts !== payment.attempts) return;
        const uncertain = Boolean(error.uncertain || current.payment.uncertain);
        return { ...current, status: 'payout_issue', payment: { ...current.payment, state: uncertain ? 'unknown' : 'failed', uncertain, error: error.message, retryable: Boolean(error.retryable) }, events: [...current.events, event('Payout needs attention')] };
      });
    }
    return store.updateClaim(id, current => {
      if (current.status === 'paid') return;
      return { ...current, status: 'paid', payment: { ...current.payment, ...result, processedAt: new Date().toISOString(), retryable: false, uncertain: false, error: null }, events: [...current.events, event(result.state === 'simulated' ? 'Simulated payout completed' : 'Stripe balance transfer completed', result.id)] };
    });
  } finally { activePayouts.delete(id); }
}
function queuePayout(id) {
  setImmediate(() => dispatchPayout(id).catch(error => console.error('Could not save payout result', id, error.message)));
}
function decide(id, { decision, note = '' }) {
  if (!['approve', 'reject'].includes(decision)) throw problem(400, 'Choose approve or decline.');
  const comment = field(note, 'Decision note', 1000, decision === 'approve');
  const claim = store.updateClaim(id, current => {
    if (current.status !== 'pending') throw problem(409, 'This claim has already been decided or is still being read. Refresh the queue.');
    const at = new Date().toISOString();
    if (decision === 'reject') return { ...current, status: 'rejected', events: [...current.events, event('Declined by reviewer', comment, at)] };
    const destinationId = mode === 'simulation' ? null : recipients.get(current.email);
    if (mode !== 'simulation' && (typeof destinationId !== 'string' || !/^acct_[A-Za-z0-9]+$/.test(destinationId))) throw problem(409, 'This claimant needs a verified Stripe Connect destination. The claim remains in your queue.');
    return { ...current, status: 'approved', payment: { provider: mode, state: 'queued', idempotencyKey: `reimbursement-${id}`, approvedAt: at, destinationId, credentialFingerprint, attempts: 0 }, events: [...current.events, event('Approved by reviewer', comment, at)] };
  });
  if (!claim) throw problem(404, 'Claim not found.');
  return claim;
}
function retry(id) {
  const claim = store.updateClaim(id, current => {
    const { payment } = current;
    if (current.status !== 'payout_issue' || !payment?.retryable || payment.provider !== mode || Date.now() - Date.parse(payment.firstAttemptAt) >= retryWindowMs) throw problem(409, 'This payout cannot be retried safely. Check the original transfer with the provider before taking further action.');
    return { ...current, status: 'approved', payment: { ...payment, state: 'queued', error: null }, events: [...current.events, event('Payout retry requested')] };
  });
  if (!claim) throw problem(404, 'Claim not found.');
  queuePayout(id);
  return claim;
}

const staticFiles = new Map([
  ['/', ['index.html', 'text/html']], ['/submit', ['index.html', 'text/html']],
  ['/app.mjs', ['app.mjs', 'text/javascript']], ['/form.mjs', ['form.mjs', 'text/javascript']], ['/review.mjs', ['review.mjs', 'text/javascript']],
  ['/app.css', ['app.css', 'text/css']], ['/form.css', ['form.css', 'text/css']], ['/review.css', ['review.css', 'text/css']],
  ['/inter.woff2', ['inter.woff2', 'font/woff2']], ['/favicon.svg', ['favicon.svg', 'image/svg+xml']]
]);

const server = createServer(async (req, res) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const method = req.method;
    if (demoOrigin && demo && req.headers.host !== demoOrigin.host && !/^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host || '')) throw problem(403, 'Use the private preview URL.');
    if (method === 'POST' && !sameOrigin(req)) throw problem(403, 'Open the app directly to make changes.');
    if (method === 'GET' && path === '/api/settings') {
      const invite = store.getInvite(url.searchParams.get('invite') || '');
      const reviewer = signedIn(req);
      return json(res, 200, { orgName, currency, categories, limitMinor, inviteRequired, mode, demo, reviewer, invite: invite && { name: invite.name, email: invite.email }, ...(reviewer && { alertEmail, emailAlerts: mailer.mode === 'resend' }) });
    }
    if (method === 'POST' && path === '/api/login') {
      const key = req.socket.remoteAddress || 'unknown';
      const now = Date.now();
      const recent = (loginFailures.get(key) || []).filter(t => now - t < 15 * 60 * 1000);
      if (recent.length >= 8) throw problem(429, 'Too many attempts. Try again in 15 minutes.');
      const { accessKey: provided } = await readJson(req, 4096);
      if (!demo && (typeof provided !== 'string' || !equal(provided, accessKey))) {
        loginFailures.set(key, [...recent, now]);
        throw problem(401, 'That access key did not match.');
      }
      loginFailures.delete(key);
      const payload = `${Math.floor(now / 1000) + sessionMaxAge}.${randomBytes(16).toString('hex')}`;
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, `${payload}.${sign(payload)}`, sessionMaxAge) });
    }
    if (method === 'POST' && path === '/api/logout') return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    if (method === 'POST' && path === '/api/claims') return json(res, 201, await newClaim(await readJson(req)));
    const track = /^\/api\/track\/([\w-]{43})$/.exec(path);
    if (method === 'GET' && track) {
      const claim = trackedClaim(store.getTrackedClaim(track[1]));
      if (!claim) throw problem(404, 'This claim link could not be found.');
      return json(res, 200, { claim });
    }
    if (path.startsWith('/api/')) {
      requireReviewer(req);
      if (method === 'GET' && path === '/api/claims') return json(res, 200, { claims: store.listClaims().map(queueClaim) });
      if (method === 'GET' && path === '/api/invites') return json(res, 200, { invites: store.listInvites() });
      if (method === 'POST' && path === '/api/invites') {
        const body = await readJson(req, 8192);
        const code = randomBytes(32).toString('base64url');
        const invite = store.addInvite({ name: field(body.name, 'Name', 100), email: checkEmail(body.email), code });
        return json(res, 201, { invite, path: `/submit?invite=${code}` });
      }
      const revoke = /^\/api\/invites\/([\w-]+)\/revoke$/.exec(path);
      if (method === 'POST' && revoke) {
        const invite = store.revokeInvite(revoke[1]);
        if (!invite) throw problem(404, 'Invitation not found.');
        return json(res, 200, { invite });
      }
      const claimRoute = /^\/api\/claims\/([\w-]+)(?:\/(receipt|decision|retry))?$/.exec(path);
      if (claimRoute) {
        const [, id, action] = claimRoute;
        if (method === 'POST' && action === 'decision') {
          let claim = decide(id, await readJson(req, 8192));
          if (claim.status === 'approved') {
            if (mode === 'simulation') claim = await dispatchPayout(id);
            else queuePayout(id);
          }
          return json(res, 200, { claim: reviewerClaim(claim) });
        }
        if (method === 'POST' && action === 'retry') return json(res, 200, { claim: reviewerClaim(retry(id)) });
        const claim = store.getClaim(id);
        if (!claim) throw problem(404, 'Claim not found.');
        if (method === 'GET' && !action) return json(res, 200, { claim: reviewerClaim(claim) });
        if (method === 'GET' && action === 'receipt') {
          const receipt = claim.receipt;
          if (!receipt) throw problem(404, 'Receipt unavailable.');
          let bytes;
          try { bytes = await readFile(resolve(receiptDirectory, receipt.storedName)); } catch (error) {
            if (error.code === 'ENOENT') throw problem(404, 'Receipt unavailable.');
            throw error;
          }
          res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
          const safeName = receipt.originalName.replace(/[^A-Za-z0-9._ -]/g, '_');
          res.writeHead(200, { 'Content-Type': receipt.mime, 'Content-Disposition': `attachment; filename="${safeName}"`, 'Cache-Control': 'no-store' });
          return res.end(bytes);
        }
      }
      throw problem(404, 'This endpoint could not be found.');
    }
    const asset = staticFiles.get(path);
    if (method === 'GET' && asset) {
      const [name, mime] = asset;
      const bytes = await readFile(resolve(here, 'public', name));
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
      return res.end(bytes);
    }
    throw problem(404, 'Page not found.');
  } catch (error) {
    if (!error.status) console.error('Request failed', req.method, error.message);
    if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong. Please try again.' });
    else res.end();
  }
});
server.requestTimeout = 60_000;
if (demo && store.listClaims().length === 0) await seedDemo({ store, receiptDirectory, categories, limitMinor });
for (const claim of store.listClaims()) {
  if (claim.status === 'reviewing') scheduleReview(claim.id);
  if (claim.status === 'approved') queuePayout(claim.id);
}
if (mailer.mode === 'resend') {
  const scanEmailQueue = () => {
    for (const claim of store.listClaims()) {
      if (claim.reviewEmail?.state === 'queued') dispatchEmail(claim.id);
    }
  };
  setImmediate(scanEmailQueue);
  setInterval(scanEmailQueue, 15_000).unref();
}
server.listen(port, process.env.HOST || (demo && !appOrigin ? '127.0.0.1' : '0.0.0.0'), () => console.log(`Quitus listening on ${server.address().port} (${demo ? 'demo, ' : ''}${mode})`));
