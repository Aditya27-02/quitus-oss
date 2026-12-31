import { renderForm } from './form.mjs';
import { openReview } from './review.mjs';

const paths = {
  inbox: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 13h5l2 3h4l2-3h5"/>',
  wallet: '<path d="M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H6a3 3 0 0 1-3-3V7"/><path d="M17 14h1"/>',
  link: '<path d="M10 13a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7M14 11a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>',
  external: '<path d="M13 5h6v6m0-6-8 8m7 0v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
  plus: '<path d="M12 5v14m-7-7h14"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  flag: '<path d="M5 21V4m0 1c4-3 8 3 14 0v10c-6 3-10-3-14 0"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  circleCheck: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  shield: '<path d="M12 22s7-3 7-10V5l-7-3-7 3v7c0 7 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  logout: '<path d="M11 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h6m-1-8h10m-4-4 4 4-4 4"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
};
const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
const logo = '<span class="brand-mark" aria-hidden="true"><svg width="23" height="23" viewBox="0 0 64 64" fill="none"><path d="M13 41 31 23h14L27 41H13Zm0-15 10-10h14L27 26H13Zm14 22 6-6h15l-6 6H27Z" fill="currentColor"/></svg></span>';
const escapeHTML = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const number = new Intl.NumberFormat('en-US');
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
const expenseDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const money = (minor = 0, currency = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);
const statuses = { pending: ['Awaiting approval', 'amber'], reviewing: ['Reading receipt', 'neutral'], approved: ['Payout queued', 'blue'], paid: ['Simulated payout', 'green'], rejected: ['Declined', 'neutral'], payout_issue: ['Payout issue', 'red'] };
const app = document.querySelector('#app');
const params = new URLSearchParams(location.search);
const submit = location.pathname === '/submit';
const views = new Set(['payouts', 'access']);
let view = submit ? 'submit' : views.has(params.get('view')) ? params.get('view') : 'claims';
let settings;
let claims = [];
let invites = [];
let filter = 'all';
let query = '';
let latestLink = '';
let latestInvite;
let ready = false;
let refreshActive = false;

async function api(url, options = {}) {
  const { body, headers: customHeaders, ...rest } = options;
  const response = await fetch(url, { ...rest, cache: 'no-store', headers: { ...customHeaders, ...(body !== undefined && { 'Content-Type': 'application/json' }) }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(payload?.error || 'The request could not be completed.'), { status: response.status });
  if (payload === null) throw new Error('The server response could not be read.');
  return payload;
}
function notify(message, type = 'success') {
  const item = document.createElement('div');
  item.className = `toast ${type === 'error' ? 'toast-error' : ''}`;
  item.innerHTML = `${icon(type === 'error' ? 'flag' : 'circleCheck', 19)}<span>${escapeHTML(message)}</span><button class="icon-button" aria-label="Dismiss notification">${icon('x', 16)}</button>`;
  item.querySelector('button').onclick = () => item.remove();
  document.querySelector('#toasts').append(item);
  setTimeout(() => item.remove(), 6000);
}
function brand() {
  return `<a class="brand" href="/">${logo}<span><strong>Quitus</strong><small>${escapeHTML(settings.orgName)}</small></span></a>`;
}
function modeLabel() {
  if (settings.mode === 'stripe-live') return 'Live payouts';
  if (settings.mode === 'stripe-test') return 'Stripe test mode';
  return 'Simulation mode';
}
function navigation() {
  const links = [
    ['claims', '/', 'Claims'], ['payouts', '/?view=payouts', 'Payouts'], ['access', '/?view=access', 'Access links'], ['submit', '/submit', 'Submission form'],
  ];
  return links.map(([target, href, label]) => `<a href="${href}" ${view === target ? 'aria-current="page"' : ''}>${label}</a>`).join('');
}
function masthead(small = false) {
  return `<header class="topbar ${small ? 'public-bar' : ''}">
    <div class="topbar-inner">
      ${brand()}
      ${small ? '' : `<nav class="nav-main" aria-label="Workspace">${navigation()}</nav>`}
      <div class="top-actions">
        ${small && !settings.reviewer ? '' : `<span class="mode-label${settings.mode === 'stripe-live' ? ' mode-live' : ''}"><i aria-hidden="true"></i>${modeLabel()}</span>`}
        ${small ? `<a class="back-link" href="/">${settings.reviewer ? 'Review workspace' : 'Reviewer sign in'}${icon('arrow', 15)}</a>` : `<button id="notification-button" class="icon-button notification-button" aria-label="Review notifications">${icon('bell', 19)}<span id="notice-dot" hidden></span></button><button id="account-button" class="account-button" aria-label="Reviewer account">R</button>`}
      </div>
    </div>
  </header>`;
}
function shell() {
  app.innerHTML = `${masthead()}<main id="workspace" class="workspace"></main>`;
  document.querySelector('#notification-button').addEventListener('click', showNotifications);
  document.querySelector('#account-button').addEventListener('click', showAccount);
}
function modal({ title, contents, className = '' }) {
  const dialog = document.createElement('dialog');
  dialog.className = `app-dialog ${className}`;
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<div class="dialog-inner"><header><h2>${escapeHTML(title)}</h2><button class="icon-button close-dialog" aria-label="Close">${icon('x', 20)}</button></header>${contents}</div>`;
  dialog.querySelector('.close-dialog').onclick = () => dialog.close();
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
function showAccount() {
  const email = settings.alertEmail || '';
  const dialog = modal({ title: 'Reviewer account', contents: `<div class="dialog-content"><p>You’re the final approver for ${escapeHTML(settings.orgName)}.</p><div class="account-alert">${icon('mail', 17)}<div><strong>Review alerts</strong><span>${email ? escapeHTML(email) : 'In-app inbox'}</span>${email ? `<small>${settings.emailAlerts ? 'Email delivery enabled' : 'Email delivery awaits sender setup'}</small>` : ''}</div></div>${settings.demo ? '<p class="subtle">This private preview contains fictional claims.</p>' : `<button id="logout" class="button button-secondary">${icon('logout', 17)} Sign out</button>`}</div>` });
  dialog.querySelector('#logout')?.addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST' }); location.assign('/'); } catch (error) { notify(error.message, 'error'); }
  });
}
function showNotifications() {
  const pending = claims.filter(c => c.status === 'pending');
  const dialog = modal({ title: 'Review notifications', contents: `<div class="dialog-content notification-list">${pending.length ? pending.map(c => `<button data-open="${escapeHTML(c.id)}"><span class="notification-icon">${icon('inbox', 17)}</span><span><strong>${escapeHTML(c.merchant)}</strong><small>${escapeHTML(c.name)} · ${money(c.amountMinor, c.currency)}</small></span>${icon('chevron', 17)}</button>`).join('') : '<p>No claims are waiting for your review.</p>'}</div>` });
  dialog.querySelectorAll('[data-open]').forEach(button => button.addEventListener('click', () => { dialog.close(); openClaim(button.dataset.open); }));
}
function dateLabel(value, formatter = day) {
  const date = new Date(value);
  return Number.isNaN(+date) ? '—' : formatter.format(date);
}
function statusHTML(claim) {
  const [label, color] = claim.status === 'paid' && claim.payment?.state === 'transferred' ? [claim.payment.provider === 'stripe-test' ? 'Test transfer' : 'Transferred', 'green'] : statuses[claim.status] || [claim.status, 'neutral'];
  return `<span class="status ${color}"><i></i>${escapeHTML(label)}</span>`;
}
function reviewHTML(claim) {
  if (!claim.review) return '<span class="review-state">Reading receipt</span>';
  if (claim.review.recommendation === 'ready') return `<span class="review-state ready">${icon('check', 14)} Checks passed</span>`;
  return `<span class="review-state flagged">${icon('flag', 14)} Flagged</span>`;
}
function metricsHTML() {
  const pending = claims.filter(c => c.status === 'pending');
  const paid = claims.filter(c => c.status === 'paid');
  const approvedTotal = claims.filter(c => ['approved', 'paid', 'payout_issue'].includes(c.status)).reduce((sum, c) => sum + c.amountMinor, 0);
  const blocks = [
    ['Awaiting approval', number.format(pending.length)],
    ['Flagged for review', number.format(pending.filter(c => c.review?.recommendation === 'needs_review').length)],
    ['Approved total', money(approvedTotal, settings.currency)],
    [settings.mode === 'simulation' ? 'Simulated payouts' : 'Completed transfers', number.format(paid.length)],
  ];
  return blocks.map(([label, value]) => `<div class="metric"><dt>${label}</dt><dd>${value}</dd></div>`).join('');
}
function headline() {
  if (view === 'payouts') return ['Payouts', 'Track approved reimbursements and their transfer status.'];
  if (view === 'access') return ['Access links', 'Give each claimant a private link to submit receipts.'];
  return ['Review queue', 'Review receipts and approve reimbursements.'];
}
function renderWorkspace() {
  const main = document.querySelector('#workspace');
  const [title, description] = headline();
  const accessButton = `<button class="button button-secondary" id="create-access">${icon('plus', 16)} Create access link</button>`;
  main.innerHTML = `<section class="workspace-intro"><div class="workspace-width">
    <div class="page-title"><div><h1>${title}</h1><p>${description}</p></div>${view === 'claims' ? '<div id="queue-banner" aria-live="polite"></div>' : view === 'access' ? accessButton : ''}</div>
    ${view === 'claims' ? '<dl id="metrics" class="metrics" aria-label="Claim totals"></dl>' : ''}
  </div></section><div class="workspace-width workspace-content">
    ${view === 'access' ? '<div id="access-panel"></div>' : `<section class="table-panel" aria-labelledby="table-title">
      <div class="table-header"><div><h2 id="table-title">${view === 'payouts' ? 'Payout activity' : 'Reimbursement claims'}</h2><span id="claim-count" class="claim-count"></span></div>${view === 'claims' ? accessButton : ''}</div>
      <div class="table-toolbar"><div id="filters" class="filters" aria-label="Filter claims"></div><label class="search-box">${icon('search', 17)}<span class="sr-only">Search claims</span><input id="search-claims" type="search" placeholder="Search claims" autocomplete="off"></label></div><div id="claim-table"></div>
    </section>`}</div>`;
  document.querySelector('#create-access')?.addEventListener('click', showInviteForm);
  document.querySelector('#search-claims')?.addEventListener('input', e => { query = e.target.value; fillClaims(); });
  if (view === 'access') fillAccess();
  else fillClaims();
}
function fillClaims() {
  const pending = claims.filter(c => c.status === 'pending');
  const noticeDot = document.querySelector('#notice-dot');
  if (noticeDot) noticeDot.hidden = !pending.length;
  const panel = document.querySelector('#claim-table');
  if (!panel) return;
  const banner = document.querySelector('#queue-banner');
  if (banner) {
    const title = !ready ? 'Loading claims…' : pending.length ? `${pending.length} ${pending.length === 1 ? 'claim is' : 'claims are'} waiting for review` : 'You’re all caught up';
    if (banner.dataset.title !== title) {
      banner.dataset.title = title;
      banner.innerHTML = `<h2>${title}</h2>${pending.length ? `<button id="next-claim" class="button button-primary">Review next ${icon('arrow', 16)}</button>` : ''}`;
      banner.querySelector('#next-claim')?.addEventListener('click', () => {
        const next = claims.filter(c => c.status === 'pending').sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))[0];
        if (next) openClaim(next.id);
      });
    }
    document.querySelector('#metrics').innerHTML = ready ? metricsHTML() : '';
  }
  const tabs = view === 'payouts' ? [['all', 'All payouts'], ['paid', 'Completed'], ['approved', 'Queued'], ['payout_issue', 'Needs attention']] : [['all', 'All claims'], ['pending', 'To review'], ['paid', 'Paid'], ['rejected', 'Declined']];
  document.querySelector('#filters').innerHTML = tabs.map(([key, label]) => `<button data-filter="${key}" aria-pressed="${filter === key}">${label}</button>`).join('');
  document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => { filter = button.dataset.filter; fillClaims(); document.querySelector(`[data-filter="${filter}"]`)?.focus(); }));
  const source = view === 'payouts' ? claims.filter(c => ['approved', 'paid', 'payout_issue'].includes(c.status)) : claims;
  const term = query.trim().toLowerCase();
  const rows = source.filter(c => (filter === 'all' || c.status === filter) && (!term || [c.name, c.email, c.merchant, c.category, c.reference].some(value => value?.toLowerCase().includes(term))));
  document.querySelector('#claim-count').textContent = `${rows.length} ${view === 'payouts' ? rows.length === 1 ? 'payout' : 'payouts' : rows.length === 1 ? 'claim' : 'claims'}`;
  if (!ready) { panel.innerHTML = '<div class="empty-state" role="status">Loading claims…</div>'; return; }
  if (rows.length === 0) { panel.innerHTML = `<div class="empty-state"><span class="metric-icon mint">${icon(term ? 'search' : view === 'payouts' ? 'wallet' : 'inbox', 22)}</span><strong>${term ? 'No matching claims' : view === 'payouts' ? 'No payouts here yet' : 'No claims here yet'}</strong><span>${term ? 'Try a claimant name, merchant, or claim reference.' : view === 'payouts' ? 'Approved claims will appear here.' : 'Submitted claims will appear in this queue.'}</span></div>`; return; }
  panel.innerHTML = `<div class="table-scroll"><table role="table" aria-labelledby="table-title"><thead role="rowgroup"><tr role="row"><th scope="col">Claimant</th><th scope="col">Expense</th><th scope="col">Amount</th>${view === 'claims' ? '<th scope="col">Automated check</th>' : '<th scope="col">Reference</th>'}<th scope="col">Status</th><th scope="col"><span class="sr-only">Open claim</span></th></tr></thead><tbody role="rowgroup">${rows.map(claimRow).join('')}</tbody></table></div>`;
  panel.querySelectorAll('tr[data-id]').forEach(row => row.addEventListener('click', () => openClaim(row.dataset.id)));
}
function claimRow(c) {
  return `<tr role="row" data-id="${escapeHTML(c.id)}"><td role="cell"><strong>${escapeHTML(c.name)}</strong><small>${escapeHTML(c.reference)}</small></td><td role="cell"><strong>${escapeHTML(c.merchant)}</strong><small>${escapeHTML(c.category)} <span aria-hidden="true">·</span> ${dateLabel(c.expenseDate, expenseDay)}</small></td><td role="cell" class="amount">${money(c.amountMinor, c.currency)}</td><td role="cell">${view === 'claims' ? reviewHTML(c) : `<span class="provider-ref">${escapeHTML(c.payment?.id || '—')}</span>`}</td><td role="cell">${statusHTML(c)}</td><td role="cell"><button class="icon-button row-open" aria-label="Open ${escapeHTML(c.reference)} for ${escapeHTML(c.name)}">${icon('chevron', 17)}</button></td></tr>`;
}
async function openClaim(id) {
  try {
    const { claim } = await api(`/api/claims/${encodeURIComponent(id)}`);
    openReview({ claim, settings, api, notify, onChange: updated => { const i = claims.findIndex(c => c.id === updated.id); if (i !== -1) claims[i] = updated; fillClaims(); refreshClaims(); } });
  } catch (error) { notify(error.message, 'error'); }
}
async function refreshClaims(showAlerts = false) {
  if (refreshActive) return;
  refreshActive = true;
  try {
    const before = new Set(claims.filter(c => c.status === 'pending').map(c => c.id));
    const { claims: fresh } = await api('/api/claims');
    const changed = !ready || JSON.stringify(fresh) !== JSON.stringify(claims);
    const newPending = fresh.filter(c => c.status === 'pending' && !before.has(c.id));
    if (showAlerts && ready && newPending.length) notify(`${newPending.length} ${newPending.length === 1 ? 'claim is' : 'claims are'} ready for human review.`);
    claims = fresh;
    ready = true;
    if (changed) fillClaims();
  } catch (error) {
    if (error.status === 401) { settings.reviewer = false; renderLogin(); }
    else if (!ready) {
      const target = document.querySelector('#claim-table');
      if (target) target.innerHTML = `<div class="empty-state"><strong>Couldn’t load claims</strong><span>${escapeHTML(error.message)}</span><button id="refresh-claims" class="button button-secondary">Try again</button></div>`;
      document.querySelector('#refresh-claims')?.addEventListener('click', () => refreshClaims());
    }
  } finally { refreshActive = false; }
}
async function copyLink(link, input) {
  try { await navigator.clipboard.writeText(link); notify('Access link copied.'); }
  catch { input.focus(); input.select(); notify('Select and copy the highlighted link.'); }
}
function generatedLink() {
  return `<div class="generated-link"><strong>Private submission link</strong><p>Share this link directly with ${escapeHTML(latestInvite?.name)}.</p><div><input aria-label="Private submission link" readonly value="${escapeHTML(latestLink)}"><button class="button button-secondary" data-copy>${icon('copy', 16)} Copy</button></div><a class="text-link" href="${escapeHTML(latestLink)}" target="_blank" rel="noopener noreferrer">Open submission form ${icon('external', 15)}</a></div>`;
}
function showInviteForm() {
  const dialog = modal({ title: 'Create access link', contents: `<form id="invite-form" class="dialog-content"><p>Use the claimant’s name and work email. They’ll be prefilled on the form.</p><label class="field"><span>Full name</span><input name="name" autocomplete="name" maxlength="100" required></label><label class="field"><span>Work email</span><input name="email" type="email" autocomplete="email" maxlength="160" required></label><p class="field-error" role="alert" hidden></p><button class="button button-primary" type="submit">${icon('link', 17)} Generate link</button></form>` });
  const form = dialog.querySelector('form');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const button = form.querySelector('[type=submit]');
    const errorText = form.querySelector('.field-error');
    errorText.hidden = true;
    button.disabled = true;
    try {
      const { invite, path } = await api('/api/invites', { method: 'POST', body: data });
      latestLink = new URL(path, location.origin).href;
      latestInvite = invite;
      invites = [invite, ...invites];
      form.innerHTML = generatedLink();
      form.querySelector('[data-copy]').addEventListener('click', () => copyLink(latestLink, form.querySelector('input')));
      form.querySelector('[data-copy]').focus();
      if (view === 'access') fillAccess();
      notify('Private access link created.');
    } catch (error) { errorText.textContent = error.message; errorText.hidden = false; button.disabled = false; }
  });
}
function fillAccess() {
  const panel = document.querySelector('#access-panel');
  if (!panel) return;
  panel.innerHTML = `${latestLink ? `<section class="table-panel access-latest">${generatedLink()}</section>` : ''}<section class="table-panel" aria-label="Claimant access links"><div class="table-header"><div><h2>Claimant access</h2><span class="claim-count">${invites.filter(i => !i.revokedAt).length} active</span></div></div>${invites.length ? `<div class="table-scroll"><table><thead><tr><th>Claimant</th><th>Created</th><th>Status</th><th><span class="sr-only">Manage access</span></th></tr></thead><tbody>${invites.map(i => `<tr><td><strong>${escapeHTML(i.name)}</strong><small>${escapeHTML(i.email)}</small></td><td>${dateLabel(i.createdAt)}</td><td><span class="status ${i.revokedAt ? 'neutral' : 'green'}"><i></i>${i.revokedAt ? 'Revoked' : 'Active'}</span></td><td>${i.revokedAt ? '' : `<button class="button button-secondary button-compact" data-revoke="${escapeHTML(i.id)}">Revoke</button>`}</td></tr>`).join('')}</tbody></table></div>` : `<div class="empty-state"><span class="metric-icon mint">${icon('link', 22)}</span><strong>No access links yet</strong><span>Create one for a claimant to get started.</span></div>`}</section>`;
  panel.querySelector('[data-copy]')?.addEventListener('click', () => copyLink(latestLink, panel.querySelector('input')));
  panel.querySelectorAll('[data-revoke]').forEach(button => button.addEventListener('click', () => {
    const invite = invites.find(i => i.id === button.dataset.revoke);
    const dialog = modal({ title: 'Revoke access link', contents: `<div class="dialog-content"><p>${escapeHTML(invite.name)} will need a new link to submit another claim.</p><button id="confirm-revoke" class="button button-primary">Revoke link</button></div>` });
    dialog.querySelector('#confirm-revoke').onclick = async function () {
      this.disabled = true;
      try {
        const { invite: updated } = await api(`/api/invites/${encodeURIComponent(invite.id)}/revoke`, { method: 'POST' });
        invites = invites.map(i => i.id === updated.id ? updated : i);
        if (updated.id === latestInvite?.id) { latestLink = ''; latestInvite = null; }
        dialog.close(); fillAccess(); notify('Access link revoked.');
      } catch (error) { this.disabled = false; notify(error.message, 'error'); }
    };
  }));
}
function renderLogin() {
  app.innerHTML = `${masthead(true)}<main class="login-wrap"><form id="login" class="login-card"><span class="metric-icon mint">${icon('shield', 24)}</span><h1>Reviewer sign in</h1><p>Enter your workspace access key to review claims.</p><label class="field"><span>Access key</span><input type="password" name="accessKey" autocomplete="current-password" required></label><p class="field-error" role="alert" hidden></p><button class="button button-primary" type="submit">Sign in ${icon('arrow', 17)}</button><a href="/submit" class="text-link">Submitting an expense? ${icon('arrow', 15)}</a></form></main>`;
  const form = document.querySelector('#login');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const errorText = form.querySelector('.field-error');
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    errorText.hidden = true;
    try { await api('/api/login', { method: 'POST', body: Object.fromEntries(new FormData(form)) }); location.reload(); }
    catch (error) { errorText.textContent = error.message; errorText.hidden = false; button.disabled = false; }
  });
}
async function start() {
  const inviteCode = params.get('invite') || '';
  settings = await api(`/api/settings${inviteCode && submit ? `?invite=${encodeURIComponent(inviteCode)}` : ''}`);
  if (submit) {
    app.innerHTML = `${masthead(true)}<main id="submit-main" class="submit-main"></main>`;
    renderForm(document.querySelector('#submit-main'), { settings, api, notify, inviteCode, trackingToken: params.get('claim') || '' });
    return;
  }
  if (!settings.reviewer) { renderLogin(); return; }
  shell();
  renderWorkspace();
  await refreshClaims();
  if (view === 'access') {
    try { ({ invites } = await api('/api/invites')); fillAccess(); } catch (error) { notify(error.message, 'error'); }
  }
  const deepLink = params.get('claim');
  if (deepLink) await openClaim(deepLink);
  setInterval(() => { if (settings.reviewer && !document.hidden) refreshClaims(true); }, 5000);
}
start().catch(error => { app.innerHTML = `<main class="login-wrap"><div class="login-card"><h1>Quitus couldn’t load</h1><p>${escapeHTML(error.message)}</p><a href="/" class="button button-primary">Reload workspace</a></div></main>`; });
