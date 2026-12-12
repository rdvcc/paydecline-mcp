#!/usr/bin/env tsx
/**
 * Drift Radar: compares the local code registries with machine-readable upstream code lists.
 *
 * Coverage (only these are checked automatically):
 *   - stripe (decline codes)  vs stripe-go error.go DeclineCode constants
 *   - stripe (advice codes)   vs Stripe OpenAPI charge_outcome.advice_code enum
 *   - paddle                  vs paddle-node-sdk ErrorCode union type
 *   - paypal                  vs PayPal Orders v2 OpenAPI processor_response.response_code enum
 *   - mastercard_mac          vs PayPal Orders v2 OpenAPI processor_response.payment_advice_code enum
 * Every other registry (Visa, Mastercard DE39, ISO 8583, Amex, Discover/UnionPay, Adyen, Checkout.com,
 * Braintree, Square, AVS, CVV2, EMV 3DS2) has no machine-readable upstream here and is NOT checked;
 * see each entry's provenance for the manual check.
 *
 * Both directions are reported:
 *   added_upstream = in the upstream list, missing locally
 *   local_only     = in the local registry, missing upstream (drift unless allow-listed with a source)
 * A source that cannot be fetched or parsed is a failure (exit 1), never "no drift".
 * Exit codes: 0 = all sources checked (drift may be present), 1 = a source failed,
 *             2 = drift present and --fail-on-drift given.
 * Only code tokens are compared; no upstream prose is stored.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface DriftResult {
  check: string;
  local_registry: string;
  source: string;
  upstream_count: number;
  local_count: number;
  added_upstream: string[];
  local_only: string[];
  local_only_allowlisted: string[];
  error?: string;
}

/** Local codes that are documented elsewhere but absent from the machine-readable upstream file. */
const LOCAL_ONLY_ALLOWLIST: Record<string, Record<string, { source: string; reason: string }>> = {
  stripe_decline: Object.fromEntries(
    ['authentication_not_handled', 'incorrect_address', 'mobile_device_authentication_required'].map((c) => [
      c,
      {
        source: 'https://docs.stripe.com/declines/codes',
        reason: 'Listed on the Stripe decline-codes page but not (yet) a DeclineCode constant in stripe-go.',
      },
    ])
  ),
  paddle: {
    payment_attempt_expired: {
      source: 'https://developer.paddle.com/api-reference/transactions/get-transaction',
      reason: 'Listed in the Paddle API reference for payments[].error_code but not in the SDK ErrorCode type.',
    },
  },
  paypal_advice_vs_mac: {
    '05': {
      source: 'https://docs.payabl.com/docs/mastercard-merchant-advice-codes',
      reason: 'Mastercard MAC published by acquirers; PayPal does not pass it through in payment_advice_code.',
    },
    '41': {
      source: 'https://developer.paypal.com/braintree/docs/reference/general/merchant-responses/merchant-advice-codes/',
      reason: 'Mastercard MAC published by Braintree/TabaPay/payabl; not in the PayPal Orders v2 enum.',
    },
    '42': {
      source: 'https://developers.tabapay.com/docs/merchant-advice-code-mac',
      reason: 'Mastercard MAC (sanctions scoring) published by TabaPay/payabl; not in the PayPal Orders v2 enum.',
    },
  },
};

type LocalEntry = { code: string; sub_protocol?: string };

function loadLocal(provider: string, filter: (e: LocalEntry) => boolean, map: (c: string) => string = (c) => c): Set<string> {
  const doc = JSON.parse(readFileSync(resolve(process.cwd(), `data/providers/${provider}.json`), 'utf8'));
  return new Set((doc.entries as LocalEntry[]).filter(filter).map((e) => map(e.code)));
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': 'paydecline-mcp-drift-radar/1.1' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

function compare(check: string, localRegistry: string, source: string, upstream: Set<string>, local: Set<string>): DriftResult {
  if (upstream.size === 0) throw new Error('upstream list parsed as empty (format changed?)');
  const allow = LOCAL_ONLY_ALLOWLIST[check] ?? {};
  const localOnlyAll = [...local].filter((c) => !upstream.has(c)).sort();
  return {
    check,
    local_registry: localRegistry,
    source,
    upstream_count: upstream.size,
    local_count: local.size,
    added_upstream: [...upstream].filter((c) => !local.has(c)).sort(),
    local_only: localOnlyAll.filter((c) => !(c in allow)),
    local_only_allowlisted: localOnlyAll.filter((c) => c in allow),
  };
}

async function guard(check: string, localRegistry: string, source: string, fn: () => Promise<DriftResult>): Promise<DriftResult> {
  try {
    return await fn();
  } catch (e) {
    return {
      check,
      local_registry: localRegistry,
      source,
      upstream_count: 0,
      local_count: 0,
      added_upstream: [],
      local_only: [],
      local_only_allowlisted: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

const STRIPE_GO = 'https://raw.githubusercontent.com/stripe/stripe-go/master/error.go';
const STRIPE_OPENAPI = 'https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json';
const PADDLE_SDK = 'https://raw.githubusercontent.com/PaddleHQ/paddle-node-sdk/main/src/enums/shared/error-code.ts';
const PAYPAL_SPEC = 'https://raw.githubusercontent.com/paypal/paypal-rest-api-specifications/main/openapi/checkout_orders_v2.json';

const checkStripeDecline = () =>
  guard('stripe_decline', 'stripe (decline_code)', STRIPE_GO, async () => {
    const txt = await fetchText(STRIPE_GO);
    const upstream = new Set(Array.from(txt.matchAll(/DeclineCode\w+\s+DeclineCode\s*=\s*"([^"]+)"/g), (m) => m[1]!));
    const local = loadLocal('stripe', (e) => e.sub_protocol === 'decline_code');
    return compare('stripe_decline', 'stripe (decline_code)', STRIPE_GO, upstream, local);
  });

const checkStripeAdvice = () =>
  guard('stripe_advice', 'stripe (advice_code)', STRIPE_OPENAPI, async () => {
    const spec = JSON.parse(await fetchText(STRIPE_OPENAPI));
    const en: unknown = spec?.components?.schemas?.charge_outcome?.properties?.advice_code?.enum;
    if (!Array.isArray(en)) throw new Error('charge_outcome.advice_code enum not found');
    const local = loadLocal('stripe', (e) => e.sub_protocol === 'advice_code', (c) => c.replace(/^advice:/, ''));
    return compare('stripe_advice', 'stripe (advice_code)', STRIPE_OPENAPI, new Set(en.map(String)), local);
  });

const checkPaddle = () =>
  guard('paddle', 'paddle', PADDLE_SDK, async () => {
    const txt = await fetchText(PADDLE_SDK);
    const body = /export\s+type\s+ErrorCode\s*=([^;]+);/.exec(txt)?.[1];
    if (!body) throw new Error('ErrorCode union type not found');
    const upstream = new Set(Array.from(body.matchAll(/['"]([a-z][a-z0-9_]*)['"]/g), (m) => m[1]!));
    return compare('paddle', 'paddle', PADDLE_SDK, upstream, loadLocal('paddle', () => true));
  });

async function checkPayPal(): Promise<DriftResult[]> {
  let spec: { components?: { schemas?: { processor_response?: { properties?: Record<string, { enum?: string[] }> } } } };
  try {
    spec = JSON.parse(await fetchText(PAYPAL_SPEC));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return [
      await guard('paypal_response_code', 'paypal', PAYPAL_SPEC, async () => Promise.reject(new Error(msg))),
      await guard('paypal_advice_vs_mac', 'mastercard_mac', PAYPAL_SPEC, async () => Promise.reject(new Error(msg))),
    ];
  }
  const pr = spec?.components?.schemas?.processor_response?.properties ?? {};
  return [
    await guard('paypal_response_code', 'paypal', PAYPAL_SPEC, async () => {
      const en = pr.response_code?.enum;
      if (!Array.isArray(en)) throw new Error('processor_response.response_code enum not found');
      return compare('paypal_response_code', 'paypal', PAYPAL_SPEC, new Set(en), loadLocal('paypal', () => true));
    }),
    await guard('paypal_advice_vs_mac', 'mastercard_mac', PAYPAL_SPEC, async () => {
      const en = pr.payment_advice_code?.enum;
      if (!Array.isArray(en)) throw new Error('processor_response.payment_advice_code enum not found');
      return compare('paypal_advice_vs_mac', 'mastercard_mac', PAYPAL_SPEC, new Set(en), loadLocal('mastercard_mac', () => true));
    }),
  ];
}

const NOT_COVERED = [
  'visa',
  'mastercard',
  'iso8583_de39_1987',
  'iso8583_de39_2023',
  'amex',
  'discover_jcb_upi',
  'adyen',
  'checkout_com',
  'braintree',
  'square',
  'avs',
  'cvv2',
  'emv_3ds2',
];

async function main() {
  const results = [...(await Promise.all([checkStripeDecline(), checkStripeAdvice(), checkPaddle()])), ...(await checkPayPal())];
  const failed = results.filter((r) => r.error);
  const drifted = results.filter((r) => !r.error && (r.added_upstream.length > 0 || r.local_only.length > 0));
  const report = {
    checked_at: new Date().toISOString(),
    coverage: {
      checked_registries: ['stripe', 'paddle', 'paypal', 'mastercard_mac (against the PayPal advice-code enum only)'],
      not_checked_registries: NOT_COVERED,
      note: 'Only registries with a machine-readable upstream list are compared. Unchecked registries rely on the manual check recorded in each entry\'s provenance.',
    },
    summary: {
      sources_ok: results.length - failed.length,
      sources_failed: failed.map((r) => r.check),
      checks_with_drift: drifted.map((r) => `${r.check}: +${r.added_upstream.length} upstream-only, ${r.local_only.length} local-only`),
    },
    results,
  };
  console.log(JSON.stringify(report, null, 2));
  if (failed.length > 0) {
    console.error(`[drift-radar] ${failed.length} source(s) failed: ${failed.map((r) => `${r.check} (${r.error})`).join('; ')}`);
    process.exit(1);
  }
  if (drifted.length > 0 && process.argv.includes('--fail-on-drift')) process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
