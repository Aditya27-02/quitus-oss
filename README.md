# Quitus reimbursements

Self-hostable reimbursement management for student organizations, nonprofits, and small teams. Quitus is available under the MIT license as a self-hosted preview. Test with fictional data and simulated payouts first.

Quitus stores receipts and checks their contents when an invited claimant submits a USD reimbursement. The reviewer sees the original file, extracted text, flagged findings, and approval history. Explicit reviewer approval releases a payout. Claimants can check the decision using their private tracking link.

## Quick start (fictional demo)

With Docker and Compose installed, run `docker compose up --build` and open http://127.0.0.1:3000. The provided configuration uses simulated payouts and temporary storage, binds to loopback, and must not receive real receipts. See [deployment guidance](docs/deployment.md).

## Run locally

Use Node.js 24 or newer, Poppler (`pdftotext` and `pdftoppm`), and Tesseract with English language data. The application uses SQLite and local receipt files. Run `npm test` for the integrated workflow and provider tests.

Run `npm run demo` and visit `http://127.0.0.1:3000/` for a local, fictional demo. Use **Create access link** to try a new submission. The demo signs the reviewer in automatically and records simulated payouts. The demo command ignores production environment variables, binds to loopback, and uses a temporary data directory. Keep real receipts out of the demo.

For an invitation-only instance, copy `.env.example` to `.env` and set a private reviewer access key generated with `openssl rand -hex 32`. Run `npm start`. Sign in with the key, create an individual access link, and send it directly to the claimant. Each link fixes the claimant name and email, remains valid until revoked, and is shown in full only when created.

## Deploy for your team

Run one app process behind an HTTPS reverse proxy. Set `APP_ORIGIN` to that HTTPS origin and mount `DATA_DIR` on a private, persistent volume. Keep the SQLite database and receipt files together in encrypted backups. Run Poppler and Tesseract under OS-level resource limits. Leave `DEMO_MODE=0` and store credentials in the host’s secrets manager. Set your categories and, if desired, an amount that flags a claim for review through `REVIEW_LIMIT_MINOR` in cents.

### Review email

Review requests appear in the dashboard as soon as receipt checks finish. For email delivery, set `REVIEW_ALERT_EMAIL` to the reviewer’s address, configure `RESEND_API_KEY` and `RESEND_FROM` with a verified sender, and set `APP_ORIGIN`. The email carries the claim reference and a link that requires reviewer sign-in. The app records when Resend accepts the email and retries eligible failures. Original receipts stay in the app.

### Stripe Connect

Start with `PAYOUT_MODE=stripe-test`, a matching Stripe key, and a funded test platform with test connected accounts. Set `PAYOUT_RECIPIENTS_JSON` to a JSON object that maps each verified claimant email to its onboarded `acct_…` destination. The app gets transfer destinations from this list. The claimant never enters bank details in the form.

Create a test claim and confirm that it generates exactly one transfer after your approval. Once the organization’s Stripe platform and intended recipients are onboarded and verified, create a separate live data directory and use `PAYOUT_MODE=stripe-live` with a matching live key and live destinations. A completed transfer credits the recipient’s Stripe balance. Bank delivery follows their Stripe payout schedule.

Keep unresolved transfers on the same Stripe credentials. The app uses a stable per-claim idempotency key and limits retries to 23 hours after the first attempt. If an outcome remains uncertain, use the claim ID and Stripe’s transfer metadata to reconcile it before any replacement payment.

## What the receipt check reads

JPEG, PNG, and PDF receipts up to 8 MB are saved before reading. The review extracts text from up to four PDF pages and tries OCR on the first page of an image-only PDF. It compares the merchant, date, total, and currency when available. It flags ambiguous or missing amounts, unreadable receipts, unpaid estimates, and files that match an earlier submission byte for byte. It displays the stated business purpose for the reviewer. Every claim requires a human decision.

## License

Project code is [MIT-licensed](LICENSE). The bundled Inter font retains its [SIL Open Font License](public/inter-OFL.txt).

## Development and contribution

- [Contributing guide](CONTRIBUTING.md)
- [Security guidance](SECURITY.md)
- [Roadmap and proposed contributor issues](ROADMAP.md)
- [Release and deployment checklist](docs/release-checklist.md)

The current implementation uses OCR and rule-based receipt checks; every claim requires a human decision. It is not a certified financial or security product.
