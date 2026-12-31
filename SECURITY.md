# Security

Quitus processes sensitive financial documents. Treat it as pre-release software; it is not independently security-audited. Do not deploy it for real claims or payouts without your own security and operational review.

## Reporting a vulnerability

Use GitHub private vulnerability reporting if enabled for this repository. If it is not enabled, contact the maintainer privately through their established contact channel. Do not create a public issue containing a vulnerability, receipt, personal information, credentials, or a working invite or tracking link. Include affected version, a synthetic reproduction, expected behavior, and impact. Please allow time for remediation before disclosure.

## Deployment boundaries

- Demo mode is for local fictional data only. It auto-authenticates reviewers and must never share storage with a live instance.
- Run the application behind HTTPS, on a private data volume, with strict filesystem permissions and encrypted backups. Restrict access to receipt files and database copies.
- Execute OCR/PDF tools as an unprivileged user with CPU, memory, disk, time, and process limits. Limit upload traffic and investigate parser isolation before production.
- Use strong, randomly generated reviewer credentials, secret storage, and separate Stripe test/live environments.
- Do not put invitation or tracking URLs in logs or analytics. Establish explicit retention and deletion policies.
- Reconcile uncertain transfers with the provider before retrying outside the documented safe window.

See [deployment guidance](docs/deployment.md) and the [release checklist](docs/release-checklist.md).
