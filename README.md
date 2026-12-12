# PayDecline MCP (`paydecline-mcp`)

[![PayDecline MCP MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/rdvcc/paydecline-mcp/badges/score.svg)](https://glama.ai/mcp/servers/rdvcc/paydecline-mcp)

> **Interactive Online Lookup:** [PayDecline Diagnostics Tool](https://rdvcc.com/en/tools/paydecline) · **Full Troubleshooting Guide:** [Payment Declined Guide](https://rdvcc.com/en/guides/payment-failed)

Offline-first, zero-key, **read-only** payment decline diagnostic engine, CLI, and **Model Context Protocol (MCP)** server covering <!-- stats:start -->59 canonical decline reasons, 853 code entries across 17 registries, and 18 composite multi-signal rules<!-- stats:end -->. Counts are the entries included in this dataset, not the networks' or gateways' full official lists; each entry carries its own verification status.

## Supported Standards & Gateways

- **Card Networks & ISO Standards**: ISO 8583:1987 DE39, ISO 8583:2023 Annex D Table D.3, Visa DE39 with Table 7-2 retry categories (including `83`, effective 25 Jul 2026, `Z5`, effective 24 Oct 2026, and `1A` and `70`, which Visa lists for the Europe and CEMEA regions only; other regions get a note), Mastercard DE39 (including `46` Closed Account and `72` Account Not Yet Activated) and 18 Mastercard Merchant Advice Codes (`01–05, 21–22, 24–30, 40–43`; MAC is applied only to Mastercard), American Express 3-digit codes, Discover / UnionPay differential codes.
- **Payment Gateways**: Selected decline/refusal codes from Stripe, Adyen, Braintree, PayPal Orders v2, Checkout.com, Square and Paddle Billing. See `data/providers/` for the exact lists and the per-entry verification status.
- **Auth & Verification Sub-Protocols**: AVS (with Discover `A/Y/W/T/X` and Amex `F/W/M` collision guards), CVV2/CVC2/CID, EMV 3DS2 (`transStatus`, `transStatusReason 01–30` + **Visa vs Mastercard DS `81` Collision Guard**, `challengeCancel 01–10`, and **Visa vs Mastercard ECI `06` Collision Guard**).

## Quick Start (MCP Server — Zero API Key)

Add to **Claude Desktop**, **Cursor**, **Claude Code**, or any MCP client:

```json
{
  "mcpServers": {
    "paydecline": {
      "command": "npx",
      "args": ["-y", "paydecline-mcp"]
    }
  }
}
```

## Glama Listing

The [PayDecline MCP listing on Glama](https://glama.ai/mcp/servers/rdvcc/paydecline-mcp) shows the server's tools and its quality score. You can also try MCP servers online with Glama's [MCP Inspector](https://glama.ai/mcp/inspector) before installing.

## Available Read-Only MCP Tools

| Tool | Read-Only | Purpose |
| --- | :---: | --- |
| `explain_decline_code` | Yes | Multi-signal diagnosis (`code` + `mastercard_mac` + `avs_code` + `cvv_code` + `3ds` + `eci` + `region` + `card_type`) with composite overrides and virtual/prepaid troubleshooting trees. |
| `translate_decline_code` | Yes | Bidirectional cross-gateway and ISO 8583 translation via the 59-reason Canonical Hub, with confidence and fidelity labels. |
| `check_retry_policy` | Yes | Conservative retry guidance, given separately for Visa (Table 7-2: Cat 1 = never reattempt; Cat 2–4 = 20/30d scheme ceiling, 15 conservative, CIT/MIT counted separately) and Mastercard (10/24h and 35/30d excess-attempt thresholds; MAC `03`/`21` = do not retry, fee if a retry within 30 days is declined again with `03`/`21`; MAC `24–30` timed waits). `transaction_type` defaults to unknown and both CIT and MIT cases are described. Not legal or scheme-compliance advice. |
| `validate_billing_address` | Yes | Structural billing-address format checker (ASCII, house-number presence, US state / Canadian province codes, postal-code formats, and a note when the issuer country is outside Visa's mandatory-AVS regions). Strictly a validator, never generates addresses. |
| `calculate_auth_buffer` | Yes | Rule-of-thumb calculator for a safe card balance from FX fee, sales tax/VAT, pending holds and scenario cushions. Cushion and hold values are heuristic assumptions, not platform-published figures. |

AI payment compatibility observations are not part of this package; see [rdvcc.com/en/research/ai-payment-compatibility](https://rdvcc.com/en/research/ai-payment-compatibility).

## CLI Usage

```bash
# Multi-signal composite diagnosis (Mastercard MAC 03 overrides a soft-looking 05 to a do-not-retry stop)
npx paydecline explain 05 --provider mastercard --mac 03

# Translate Stripe decline code to Visa, Mastercard, Adyen, and Braintree
npx paydecline translate authentication_required --from stripe --to visa,mastercard,adyen,braintree

# Conservative Visa / Mastercard retry guidance before dunning
npx paydecline retry 51 --network visa --type MIT --30d 16 --cross-border

# Validate AVS billing address formatting
npx paydecline address --street "123 Main St" --city "Austin" --state TX --postal 78701 --country US

# Estimate cross-border + pre-auth hold buffer
npx paydecline buffer --amount 100 --billing-currency EUR --card-currency USD --scenario ad_platform_threshold
```

## Security & Legal Architecture

- **PAN input guard**: Do not pass card numbers, CVV/CVC or one-time codes. Inputs containing a Luhn-valid 13–19 digit sequence are rejected. This guard is a safety net, not a PCI DSS compliance control.
- **Data sources**: Explanations are written for this project. Code lists were compiled from public network rules and gateway documentation; see each entry's `provenance` for what was checked. A drift-check script (`scripts/drift-radar.ts`) compares Stripe, Paddle and PayPal code lists with their public SDK/OpenAPI files in both directions (and the Mastercard MAC list against PayPal's advice-code enum); the other 13 registries have no machine-readable upstream and are not checked by it. It is not yet run on a schedule. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md), [TRADEMARKS.md](./TRADEMARKS.md), and [SECURITY.md](./SECURITY.md).

## Maintained By

Maintained by RDVCC ([rdvcc.com](https://rdvcc.com/en/tools/paydecline)). Operated by AGGS TECHNOLOGY SERVICES CO., LIMITED (Hong Kong). Deep-dive guides: [Payment Failed Hub](https://rdvcc.com/en/guides/payment-failed) · [Stripe Card Declined](https://rdvcc.com/en/errors/stripe-card-declined) · [3DS Authentication Failed](https://rdvcc.com/en/errors/3ds-authentication-failed).
