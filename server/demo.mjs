import { randomBytes } from 'node:crypto';
import { createPayoutProvider } from './payout.mjs';
import { reviewReceipt, saveReceipt } from './receipt.mjs';

const examples = [
  {
    number: 1048, name: 'Maya Chen', merchant: 'Amtrak', amountMinor: 12850,
    category: 'Travel & transit', status: 'pending', submittedHoursAgo: 2, expenseHoursAgo: 30,
    description: 'Round-trip train fare for the program kickoff with our regional partners.',
    item: 'Round-trip rail fare',
  },
  {
    number: 1047, name: 'Jordan Ellis', merchant: 'Offsite Kitchen', amountMinor: 18640,
    receiptTotal: 14860, category: 'Meals & hospitality', status: 'pending', submittedHoursAgo: 5, expenseHoursAgo: 53,
    description: 'Lunch for the planning workshop. Eight teammates attended.',
    item: 'Workshop lunch and service',
  },
  {
    number: 1046, name: 'Priya Shah', merchant: 'Figma', amountMinor: 7200,
    receiptFrom: 1043, category: 'Software & subscriptions', status: 'pending', submittedHoursAgo: 9, expenseHoursAgo: 168,
    description: 'Monthly design workspace subscription for the community site refresh.',
    item: 'Design workspace seats',
  },
  {
    number: 1045, name: 'Sam Rivera', merchant: 'Office Depot', amountMinor: 6428,
    category: 'Office & supplies', status: 'pending', submittedHoursAgo: 27, expenseHoursAgo: 70,
    description: 'Name tags, markers, and print supplies for the volunteer orientation.',
    item: 'Orientation supplies',
  },
  {
    number: 1044, name: 'Ava Thompson', merchant: 'Uber', amountMinor: 4216,
    category: 'Travel & transit', status: 'paid', submittedHoursAgo: 56, expenseHoursAgo: 80,
    description: 'Ride from the station to the conference venue with presentation materials.',
    item: 'Ride to conference venue',
  },
  {
    number: 1043, name: 'Julian Brooks', merchant: 'Figma', amountMinor: 7200,
    category: 'Software & subscriptions', status: 'paid', submittedHoursAgo: 88, expenseHoursAgo: 168,
    description: 'Three design workspace seats for the community site refresh team.',
    item: 'Design workspace seats',
  },
  {
    number: 1042, name: 'Morgan Reed', merchant: 'Blue Bottle Coffee', amountMinor: 1875,
    category: 'Meals & hospitality', status: 'rejected', submittedHoursAgo: 112, expenseHoursAgo: 134,
    description: 'Coffee and breakfast on the way into the office.',
    item: 'Coffee and breakfast',
  },
];

function pdfString(text) {
  return text.replace(/[\\()]/g, '\\$&');
}

function demoReceipt({ merchant, expenseDate, item, total, number }) {
  const body = [
    '0.11 0.18 0.16 rg',
    `BT /F2 29 Tf 55 696 Td (${pdfString(merchant)}) Tj ET`,
    '0.29 0.35 0.33 rg',
    'BT /F1 12 Tf 55 671 Td (Payment receipt) Tj ET',
    '0.80 0.85 0.83 RG 55 647 m 557 647 l S',
    '0.11 0.18 0.16 rg',
    `BT /F1 13 Tf 55 619 Td (Date: ${expenseDate}) Tj ET`,
    `BT /F1 13 Tf 55 595 Td (Receipt number: DEMO-${number}) Tj ET`,
    `BT /F1 13 Tf 55 545 Td (${pdfString(item)}) Tj ET`,
    '0.80 0.85 0.83 RG 55 519 m 557 519 l S',
    '0.11 0.18 0.16 rg',
    `BT /F2 17 Tf 55 484 Td (Total paid USD $${(total / 100).toFixed(2)}) Tj ET`,
    '0.29 0.35 0.33 rg',
    'BT /F1 11 Tf 55 445 Td (Fictional receipt for the reimbursement preview.) Tj ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];
  let document = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(document);
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const xref = Buffer.byteLength(document);
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n`;
  document += `<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(document);
}

export async function seedDemo({ store, receiptDirectory, categories, limitMinor = 50000 }) {
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const currency = 'USD';
  const policy = { currency, categories, limitMinor };
  const provider = createPayoutProvider();
  const dataByNumber = new Map();

  for (const example of [...examples].reverse()) {
    const { number, name, merchant, amountMinor, description, status } = example;
    const openTime = now - example.submittedHoursAgo * hour;
    const submittedAt = new Date(openTime).toISOString();
    const expenseDate = new Date(now - example.expenseHoursAgo * hour).toISOString().slice(0, 10);
    const category = categories.includes(example.category) ? example.category : categories[0];
    const nameSlug = name.toLowerCase().replaceAll(' ', '.');
    const merchantSlug = merchant.toLowerCase().replaceAll(' ', '-');
    const receiptData = example.receiptFrom ? dataByNumber.get(example.receiptFrom) : demoReceipt({
      merchant, expenseDate, item: example.item, total: example.receiptTotal ?? amountMinor, number,
    });
    dataByNumber.set(number, receiptData);
    const receipt = await saveReceipt({
      directory: receiptDirectory,
      filename: `${merchantSlug}-${expenseDate}.pdf`,
      data: receiptData,
    });
    const id = `demo-${number}`;
    const claim = {
      id, reference: `CL-${number}`, name, email: `${nameSlug}@example.com`,
      merchant, amountMinor, currency, category, expenseDate, description, status,
      submittedAt, receipt, review: null, payment: null, events: [],
    };
    claim.review = await reviewReceipt({
      directory: receiptDirectory, receipt, claim, policy, duplicate: store.hasReceipt(receipt.sha256, id),
    });
    const reviewedAt = new Date(openTime + hour / 60).toISOString();
    claim.events = [
      { label: 'Claim submitted', at: submittedAt },
      { label: 'Receipt reviewed', at: reviewedAt, note: claim.review.summary },
      { label: 'Human review requested', at: reviewedAt },
    ];

    if (status === 'paid') {
      const approvedAt = new Date(openTime + hour).toISOString();
      const processedAt = new Date(openTime + hour + 1000).toISOString();
      const idempotencyKey = `reimbursement-${id}`;
      const result = await provider.pay({ idempotencyKey, claimId: id, amountMinor, currency, approvedAt });
      claim.payment = { ...result, approvedAt, processedAt, idempotencyKey, attempts: 1, firstAttemptAt: approvedAt };
      claim.events.push({ label: 'Approved by reviewer', at: approvedAt });
      claim.events.push({ label: 'Simulated payout completed', at: processedAt, note: result.id });
    }

    if (status === 'rejected') {
      claim.events.push({
        label: 'Declined by reviewer', at: new Date(openTime + hour).toISOString(),
        note: 'This purchase was a personal meal and did not qualify for reimbursement.',
      });
    }

    store.addClaim(claim, randomBytes(32).toString('base64url'));
  }
}
