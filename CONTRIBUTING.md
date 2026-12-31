# Contributing to Quitus

Thank you for improving reimbursement workflows for small teams. Contributions are welcome, especially fixes that improve setup, usability, privacy, and reliability.

## Getting started

1. Choose an issue or propose a specific improvement. Discuss significant changes first.
2. Install Node.js 24+, Poppler and Tesseract (English language data).
3. Run `npm test`. For a fictional local demo use `npm run demo`.
4. Create a focused branch, add or update tests, and describe the behavior and verification in your pull request.

Use synthetic receipts, test addresses, and mock providers only. Never include real claims, credentials, invite links, tracking links, bank details, or identifying data in a commit, issue, screenshot, or test fixture. Do not use live payout credentials for development.

## Review checklist

- Tests pass, including relevant regression tests.
- Changes preserve explicit human approval and payout idempotency.
- No sensitive data is logged or disclosed.
- User-facing changes are keyboard-accessible and understandable.
- New dependencies are justified and license-compatible.
- Documentation reflects behavior.

Contributions are reviewed on their merit. Please do not submit trivial or duplicate changes solely to increase contribution counts. Only submit material you have the right to license under the project's MIT license.

Report suspected vulnerabilities privately; see [SECURITY.md](SECURITY.md).
