# Security Policy

## Card data boundary

`paydecline-mcp` is an **offline, read-only diagnostic engine**. The MCP server and CLI make no network calls, use no database and need no API key. The optional maintenance script `scripts/drift-radar.ts` fetches public files from GitHub. The tools are not designed to receive cardholder data; inputs that look like card numbers are rejected.

- Every tool entrypoint runs a card-number input guard (`src/engine/pan-guard.ts`) that rejects any 13–19 digit Luhn-valid sequence resembling a card number. It is a safety net, not a PCI DSS compliance control.
- The `audit-log` CLI command automatically redacts potential Luhn-valid PAN sequences before parsing.
- All MCP tools declare `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint: false`.

## Reporting a Vulnerability

Please report security issues privately via email to `support@rdvcc.com` with subject `[SECURITY] paydecline-mcp`. Do not open public GitHub issues for undisclosed vulnerabilities.
