# Release and deployment checklist

Quitus is pre-release software intended for synthetic data and simulated payouts until deployment and security reviews are complete.

For each new release:

- Confirm rights to distribute all added code, assets, and contributions; preserve third-party notices.
- Review tracked files and all public Git history for credentials, identifying data, receipts, or financial records.
- Run automated tests and verify a clean local demo. Build and smoke-test the container on a supported Docker host.
- Review changes affecting authentication, upload parser isolation, resource limits, data retention, payment approval, and payout reconciliation.
- Verify the repository security-reporting channel and update release notes.

For a real-data deployment, follow [deployment guidance](deployment.md) and [SECURITY.md](../SECURITY.md). A passing test suite does not imply that the application is independently security-audited or suitable for every production environment.
