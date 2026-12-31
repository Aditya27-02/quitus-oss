import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const maximumReceiptBytes = 8 * 1024 * 1024;

const execute = promisify(execFile);
const pdfSignature = Buffer.from('%PDF-');
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const currencies = [
  'USD', 'CAD', 'AUD', 'NZD', 'EUR', 'GBP', 'JPY', 'CHF', 'CNY', 'INR', 'MXN',
  'BRL', 'SGD', 'HKD', 'SEK', 'NOK', 'DKK', 'PLN', 'ZAR', 'KRW', 'AED',
];
const currencyCode = new RegExp(`\\b(?:${currencies.join('|')})\\b`, 'g');

function validationError(status, message) {
  return Object.assign(new Error(message), { status });
}

function detectedFormat(data) {
  if (data.subarray(0, pdfSignature.length).equals(pdfSignature)) {
    return { extension: 'pdf', mime: 'application/pdf' };
  }
  if (data.subarray(0, pngSignature.length).equals(pngSignature)) {
    return { extension: 'png', mime: 'image/png' };
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { extension: 'jpg', mime: 'image/jpeg' };
  }
  throw validationError(415, 'Upload a PDF, JPEG, or PNG receipt.');
}

export async function saveReceipt({ directory, filename, data }) {
  if (!Buffer.isBuffer(data) || data.length === 0) {
    throw validationError(400, 'Attach a receipt file.');
  }
  if (data.length > maximumReceiptBytes) {
    throw validationError(413, 'The receipt must be 8 MB or smaller.');
  }

  const { extension, mime } = detectedFormat(data);
  const displayName = String(filename ?? '').split(/[\\/]/).at(-1)
    .replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 150);
  const storedName = `${randomUUID()}.${extension}`;

  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, storedName), data, { flag: 'wx', mode: 0o600 });

  return {
    storedName,
    originalName: displayName || `receipt.${extension}`,
    mime,
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  };
}

async function readWith(command, args) {
  const { stdout } = await execute(command, args, {
    timeout: 7_000,
    killSignal: 'SIGKILL',
    maxBuffer: 96 * 1024,
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8', OMP_THREAD_LIMIT: '2' },
  });
  return stdout;
}

function readImage(path) {
  return readWith('tesseract', [path, 'stdout', '-l', 'eng']);
}

async function readScannedPdf(path) {
  const temporary = await mkdtemp(join(tmpdir(), 'reimbursement-ocr-'));
  const image = join(temporary, 'page');
  try {
    await readWith('pdftoppm', [
      '-f', '1', '-l', '1', '-singlefile', '-scale-to', '1800', '-png', path, image,
    ]);
    return await readImage(`${image}.png`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function extractText(path, mime) {
  if (mime !== 'application/pdf') return readImage(path);

  const pdfText = await readWith('pdftotext', ['-f', '1', '-l', '4', '-layout', path, '-'])
    .catch(() => '');
  if (pdfText.trim()) return pdfText;
  return readScannedPdf(path);
}

function cleanText(text) {
  return text.normalize('NFKC')
    .replace(/\r\n?|\f/g, '\n')
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) => /[\t\n]/.test(character) ? character : ' ')
    .trim()
    .slice(0, 16_000);
}

function amountValues(text) {
  const expressions = text.matchAll(/(?<![\d.,])(?<leadingSign>[-(−]?)\s*(?:[A-Z]{2,3}[$€£¥₹]?|[$€£¥₹])?\s*(?<trailingSign>[-(−]?)\s*(?<whole>\d{1,3}(?:[., \u00a0]\d{3})+|\d+)[.,](?<fraction>\d{2})(?![\d.,])/g);
  return Array.from(expressions, ({ groups }) => {
    const minor = Number(groups.whole.replace(/[^\d]/g, '')) * 100 + Number(groups.fraction);
    return groups.leadingSign || groups.trailingSign ? -minor : minor;
  }).filter(Number.isSafeInteger);
}

function receiptTotal(lines) {
  const totalLabels = [
    [/\b(?:grand total|total charged|total paid|amount paid|amount charged|payment total|total amount)\b/i, 3],
    [/\b(?:amount due|balance due|total due)\b/i, 1],
    [/\btotal\b/i, 2],
  ];
  const partial = /\b(?:sub[ -]?total|tax total|total tax|savings|discount|items total|total items|total quantity|total before|total after discount)\b/i;
  const totals = [];

  for (const [index, line] of lines.entries()) {
    if (partial.test(line)) continue;
    const rankedLabel = totalLabels.find(([pattern]) => pattern.test(line));
    if (!rankedLabel) continue;
    const [pattern, rank] = rankedLabel;
    const valueAfterLabel = line.slice(line.search(pattern)).replace(pattern, '');
    const nearbyValues = amountValues(valueAfterLabel);
    const nextLine = lines[index + 1] ?? '';
    const amountOnly = /^(?:[A-Z]{3}\s*)?[$€£¥₹]?\s*[-(]?[\d ,.]+\)?(?:\s*[A-Z]{3})?$/;
    const values = nearbyValues.length ? nearbyValues :
      (amountOnly.test(nextLine) ? amountValues(nextLine) : []);
    for (const value of values) totals.push({ value, rank });
  }

  const strongestRank = Math.max(0, ...totals.map(({ rank }) => rank));
  const strongestValues = new Set(totals.filter(({ rank }) => rank === strongestRank)
    .map(({ value }) => value));
  return {
    value: strongestValues.size === 1 ? strongestValues.values().next().value : null,
    ambiguous: strongestValues.size > 1,
  };
}

function isoDate(year, month, day) {
  const fullYear = Number(year) < 100 ? 2000 + Number(year) : Number(year);
  const value = new Date(Date.UTC(fullYear, Number(month) - 1, Number(day)));
  if (value.getUTCFullYear() !== fullYear || value.getUTCMonth() !== Number(month) - 1 ||
      value.getUTCDate() !== Number(day)) return null;
  return value.toISOString().slice(0, 10);
}

function datesIn(line) {
  const matches = [];
  for (const [, year, month, day] of line.matchAll(/\b(20\d{2}|19\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) {
    matches.push(isoDate(year, month, day));
  }
  for (const [, first, second, year] of line.matchAll(/(?<![\d/.:-])(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})(?![\d/.:-])/g)) {
    matches.push(Number(first) > 12 ? isoDate(year, second, first) : isoDate(year, first, second));
  }
  return matches.filter(Boolean);
}

function receiptDate(lines) {
  const dateLines = lines.filter((line) => !/\b(?:due date|expires?|printed)\b/i.test(line));
  const labeled = dateLines.filter((line) => /\b(?:date|transaction|purchased)\b/i.test(line));
  const preferredDates = labeled.flatMap(datesIn);
  const possible = new Set(preferredDates.length ? preferredDates : dateLines.flatMap(datesIn));
  return possible.size === 1 ? possible.values().next().value : null;
}

function receiptMerchant(lines) {
  for (const line of lines.slice(0, 10)) {
    const explicit = line.match(/^(?:merchant(?: name)?|retailer|seller|vendor)\s*:\s*(.{2,100})$/i);
    if (explicit) return explicit[1].trim();
  }
  return lines.slice(0, 8).find((line) =>
    /\p{L}{2}/u.test(line) && !/^\d/.test(line) && line.length <= 100 &&
    !/^(?:welcome|thanks?|tax invoice|payment receipt|sales receipt|receipt|invoice|duplicate|copy|transaction|customer|order|date|www|https?|telephone|phone|email|bill to|sold to|page|cashier|subtotal|total)\b/i.test(line)
  ) ?? null;
}

function receiptCurrency(text) {
  const found = new Set(text.toUpperCase().match(currencyCode) ?? []);
  for (const [pattern, currency] of [
    [/\bUS\s*\$/i, 'USD'], [/\bCA\s*\$/i, 'CAD'], [/\bAU\s*\$/i, 'AUD'],
    [/€/u, 'EUR'], [/£/u, 'GBP'], [/₹/u, 'INR'],
  ]) {
    if (pattern.test(text)) found.add(currency);
  }
  return {
    value: found.size === 1 ? found.values().next().value : null,
    ambiguous: found.size > 1,
  };
}

function normalizedMerchant(name) {
  return name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[\p{P}\p{S}]/gu, ' ').trim()
    .replace(/\s+(?:incorporated|inc|llc|ltd|limited|corp)$/, '')
    .replace(/\s+/g, ' ');
}

function paymentConcern(lines) {
  const unpaid = lines.some((line) =>
    /\b(?:unpaid|payment pending|estimate|pro forma|quote|payment declined)\b/i.test(line)
  );
  const amountDue = lines.some((line) => {
    const due = line.match(/\b(?:balance due|amount due|total due)\b(.*)/i);
    return due && amountValues(due[1]).some((amount) => amount > 0);
  });
  const invoice = lines.some((line) => /^(?:tax )?invoice\b/i.test(line));
  const evidenceOfPayment = lines.some((line) =>
    /\b(?:paid|payment received|approved|tendered|change due)\b/i.test(line)
  );
  return unpaid || amountDue || (invoice && !evidenceOfPayment);
}

export async function reviewReceipt({ directory, receipt, claim, duplicate, policy }) {
  const checks = [];
  function add(label, status, detail) {
    checks.push({ label, status, detail });
  }
  const formatMoney = (minor, currency = claim.currency) => new Intl.NumberFormat('en-US', {
    style: 'currency', currency,
  }).format(minor / 100);
  const hasCategory = policy.categories.includes(claim.category);
  add('Expense category', hasCategory ? 'pass' : 'flag', hasCategory
    ? `${claim.category} is in the reimbursement policy.`
    : `${claim.category} needs a policy exception.`);

  const permittedCurrency = policy.currency === claim.currency;
  if (!permittedCurrency) {
    add('Claim currency', 'flag', `The policy supports ${policy.currency}. This claim uses ${claim.currency}.`);
  } else if (policy.limitMinor !== null && policy.limitMinor !== undefined) {
    const withinLimit = claim.amountMinor <= policy.limitMinor;
    add('Policy limit', withinLimit ? 'pass' : 'flag', `${formatMoney(claim.amountMinor)} claimed. The review threshold is ${formatMoney(policy.limitMinor, policy.currency)}.`);
  }
  add('Duplicate receipt', duplicate ? 'flag' : 'pass', duplicate
    ? 'An identical file was submitted in another claim.'
    : 'The file does not match any other submitted receipt.');
  const hasPurpose = Boolean(claim.description?.trim());
  add('Business purpose', hasPurpose ? 'info' : 'flag', hasPurpose
    ? 'A business purpose was provided. Confirm it during review.'
    : 'The claim does not include a business purpose.');

  const rawText = await extractText(join(directory, receipt.storedName), receipt.mime).catch(() => '');
  const text = cleanText(rawText);
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const readable = /\p{L}{2}/u.test(text);
  const total = receiptTotal(lines);
  const currency = receiptCurrency(text);
  const extracted = {
    merchant: receiptMerchant(lines),
    totalMinor: total.value,
    currency: currency.value,
    date: receiptDate(lines),
    text,
  };

  add('Receipt readability', readable ? 'pass' : 'flag', readable
    ? 'Text was extracted from the saved receipt.'
    : 'The saved receipt needs manual review because no readable text could be extracted.');

  if (readable) {
    const matchesTotal = extracted.totalMinor === claim.amountMinor;
    add('Receipt total', matchesTotal ? 'pass' : 'flag', matchesTotal
      ? `The receipt total matches the ${formatMoney(claim.amountMinor)} claim.`
      : total.ambiguous ? 'The receipt shows multiple possible totals.'
        : extracted.totalMinor === null ? 'No clearly labeled receipt total was found.'
          : `Receipt total ${formatMoney(extracted.totalMinor, extracted.currency ?? claim.currency)}. Claim total ${formatMoney(claim.amountMinor)}.`);

    if (currency.ambiguous) add('Receipt currency', 'flag', 'More than one currency appears on the receipt.');
    else if (!extracted.currency) add('Receipt currency', 'info', 'The receipt did not identify a currency code.');
    else add('Receipt currency', extracted.currency === claim.currency ? 'pass' : 'flag',
      `Receipt currency ${extracted.currency}. Claim currency ${claim.currency}.`);

    add('Expense date', extracted.date === claim.expenseDate ? 'pass' : 'flag', extracted.date
      ? `Receipt date ${extracted.date}. Claim date ${claim.expenseDate}.`
      : 'No single purchase date could be read from the receipt.');

    const merchantMatches = extracted.merchant &&
      normalizedMerchant(extracted.merchant) === normalizedMerchant(claim.merchant);
    add('Receipt merchant', merchantMatches ? 'pass' : 'flag', extracted.merchant
      ? `Receipt merchant ${extracted.merchant}. Claim merchant ${claim.merchant}.`
      : 'The merchant could not be identified on the receipt.');

    if (paymentConcern(lines)) {
      add('Payment evidence', 'flag', 'The receipt appears to be unpaid, an estimate, or an invoice without a payment confirmation.');
    }
  }

  const flagCount = checks.filter(({ status }) => status === 'flag').length;
  return {
    recommendation: flagCount ? 'needs_review' : 'ready',
    summary: flagCount
      ? `${flagCount} ${flagCount === 1 ? 'item needs' : 'items need'} your attention before approval.`
      : 'The receipt and claim passed the automated checks. Final approval is required.',
    extracted,
    checks,
  };
}
