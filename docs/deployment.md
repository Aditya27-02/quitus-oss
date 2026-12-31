# Deployment

## Local installation

Install Node.js 24 or newer. On Ubuntu/Debian, install `poppler-utils tesseract-ocr tesseract-ocr-eng` via apt. On macOS with Homebrew, install `node@24 poppler tesseract`; ensure Node 24 and English Tesseract data are available on PATH.

Confirm `node --version`, `pdftotext -v`, `pdftoppm -v`, and `tesseract --list-langs`. Run `npm test`. Start the isolated local demo with `npm run demo`; it does not load `.env` and discards temporary data on normal shutdown.

## Docker demo

From the repository root:

```sh
docker compose up --build
```

Open http://127.0.0.1:3000. The bundled Compose configuration binds only to loopback, disables real payouts, uses an unprivileged process and creates temporary storage. It is intentionally nonpersistent: stopping/removing the container can delete demo claims. Never enter real information. Do not put this auto-authenticated demo behind a publicly accessible gateway.

To stop it: `docker compose down`.

## Private team instance (not the Compose demo)

Follow the [README](../README.md) for the environment settings. Use a separate data directory, disable demo mode, retain payout simulation until reviewed, generate a strong reviewer key, and set an HTTPS origin. Place the process behind an HTTPS reverse proxy and apply rate limits to login and receipt endpoints. Protect the persistent volume, back up the database and receipt directory consistently, and test restoration using synthetic data first.

The container configuration is a local demo example, not a hardened production deployment. Reverse proxies must not log invitation/tracking URLs. Use only approved providers in test mode until the payment workflow has been independently reviewed.

## Troubleshooting

- OCR unavailable: verify Poppler/Tesseract are on PATH and English data is installed.
- Login refused: check that your configured reviewer key is sufficiently long and demo mode is off.
- Email not arriving: verify Resend sender configuration, HTTPS origin, and dashboard outbox state; don't share provider keys in issues.
- Payout uncertain: reconcile the original transfer using the provider dashboard. Avoid creating a replacement transfer without review.
