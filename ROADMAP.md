# Roadmap

The aim is a useful, maintainable reimbursement workflow for small organizations that can self-host. Priorities are proposals, not commitments.

## Release readiness

- Reproducible local demo and contributor setup.
- Automated CI and regression tests.
- Ongoing security review and reliable public release processes.
- Additional pilot deployments in simulation mode.

## Contributor opportunities

Each item should become a focused issue with tests or reproduction instructions when accepted into the backlog.

| Work item | Acceptance criteria |
| --- | --- |
| Ubuntu setup guide | Clean install instructions verified using the README demo. |
| macOS setup guide | Verify supported Node version, OCR binaries, and sample workflow. |
| Troubleshooting guide | Cover common setup errors without exposing credentials. |
| Container smoke test | Start the loopback demo, exercise a synthetic claim, and stop cleanly. |
| CI container build check | Build the image without any deployment secrets. |
| CSV reimbursement export | Export authorized records with formula-injection safeguards and tests. |
| Configurable currencies | Validate amounts and currency rules; prevent mismatched provider payouts. |
| Expense category administration | Reviewer-only controls with validation and tests. |
| Dashboard filters | Search and filter requests; verify empty states. |
| Reviewer accounts | Individual identity, access revocation, audit events, and tests. |
| Receipt retention | Document and test authorized deletion/retention policies. |
| Keyboard navigation | Complete the demo workflow without a mouse. |
| Contrast and accessible labels | Audit key screens and correct documented failures. |
| Browser workflow tests | Exercise synthetic submission, rejection, and simulated payout. |
| Malformed receipt cases | Test truncated and invalid images/PDFs without real user data. |
| OCR isolation | Evaluate process/file isolation and resource limits using synthetic files. |
| Expiring invitations | Enforce expiry and revocation; add regression tests. |
| Session lifecycle | Review session invalidation and expiration without breaking authorized access. |
| Webhook adapter | Deliver minimal approved event metadata, sign requests, document retries. |
| Email template configuration | Preserve privacy and link protection; verify provider mocks. |

## Community plan

Recruit genuine users and contributors through campus developer communities, student treasurers, and self-hosting communities as the project becomes available. Begin with three to five pilot organizations using synthetic or simulated claims. Track bug reports, actual installations, and merged pull requests from distinct external contributors. Avoid manufactured or duplicate contributions. Aim for 20 distinct people who make substantive merged improvements, with no promised deadline.
