// npm-audit allowlist for ourdao-backend, read by `better-npm-audit` (see the
// `audit:npm` script in package.json, run in CI alongside `npm audit
// --audit-level=high`).
//
// Mirrors .trivyignore's policy for container-image CVEs (see
// docs/DEPLOYMENT.md's "Container security and image scanning" section):
// an upstream advisory that cannot yet be patched or represents an
// acceptable risk may be allowlisted here, but only with notes explaining
// why and an expiry date after which it must be re-evaluated. CI enforces
// this with `--require-notes --require-expiry` — an entry missing either
// fails the audit. See docs/DEPENDENCY-LICENSES.md's "npm-audit allowlist"
// section for the full policy.
//
// Unlike .trivyignore, no separate "expired entry" check is needed here:
// better-npm-audit itself stops treating an exclusion as active once its
// `expiry` date has passed, so an expired entry re-surfaces as an unhandled
// finding and the audit fails again on its own.
//
// To add an entry, append a key below:
//   "GHSA-xxxx-xxxx-xxxx": {
//     active: true,
//     notes: "Rationale for accepting this advisory. Tracking: <link>",
//     expiry: "2026-12-31",
//   },
//
// (No active allowlist entries.)
module.exports = {}
