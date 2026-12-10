# Specsplice release notes

## 0.3.2 — desktop preview

This patch preview focuses on reliability and responsiveness ahead of beta testing.

- Recover interrupted C4 diagram repairs and resume audits from saved provider checkpoints, reusing verified evidence.
- Improve handling of concurrent project access and graceful diagram provider shutdown.
- Remove arbitrary upper limits on user-configured diagram exploration budgets.
- Improve responsiveness when opening, navigating, and editing large imported diagram projects by reusing semantic snapshots, routing results, and validation.
- Disable proactive GitHub authentication by default.
- Fix desktop accessibility and keyboard-driven lazy inspector smoke coverage.
- Refresh desktop download links and the Marketplace quantity quickstart.

The portable archives remain available for Linux x86-64, macOS Apple Silicon, and macOS Intel; Windows is source-build only. The macOS downloads are ad-hoc signed, not notarized. AI generation requires an authenticated external CLI; the Order Shop tour and Marketplace quantity verification do not require an AI account.

[Previous releases](https://github.com/FrappaF/Specsplice/releases) · [Changes since 0.3.1](https://github.com/FrappaF/Specsplice/compare/v0.3.1...v0.3.2)
