#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { explainDecline } from '../engine/explain.js';
import { translateCode } from '../engine/translate.js';
import { checkRetryPolicy } from '../engine/retry.js';
import { validateBillingAddress } from '../engine/address.js';
import { calculateAuthBuffer } from '../engine/buffer.js';
import { redactPotentialPans } from '../engine/pan-guard.js';
import { loadDataset } from '../engine/index-loader.js';
import type { ProviderId } from '../schemas/canonical.js';

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = args[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function usage() {
  console.log(`paydecline v1.0.0 — Offline Payment Decline Diagnostics CLI

Usage:
  paydecline explain <code> [--provider stripe] [--network visa|mastercard|discover|amex]
                            [--mac 03] [--avs N] [--cvv N] [--3ds-reason 81] [--3ds-cancel 05]
                            [--eci 06] [--card-type virtual|prepaid] [--region EEA|US]
                            [--cross-border] [--new-card] [--zero-issuer-record]
  paydecline translate <code> --from <provider> [--to stripe,adyen,visa]
  paydecline retry <code> [--provider visa] [--network visa|mastercard] [--mac 03]
                          [--type CIT|MIT] [--24h 1] [--30d 5] [--cross-border] [--region EEA|US]
  paydecline address --street "123 Main St" --city "Austin" --state TX --postal 78701 --country US
  paydecline buffer --amount 100 --billing-currency EUR --card-currency USD --scenario ad_platform_threshold
  paydecline audit-log <file.json|file.jsonl> [--provider stripe]
  paydecline stats
`);
}

function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    return;
  }

  const { positional, flags } = parseFlags(rest);
  const str = (k: string) => (typeof flags[k] === 'string' ? (flags[k] as string) : undefined);
  const bool = (k: string) => flags[k] === true || flags[k] === 'true';

  if (cmd === 'stats') {
    console.log(JSON.stringify(loadDataset().stats, null, 2));
    return;
  }

  if (cmd === 'explain') {
    const code = positional[0] ?? str('code');
    if (!code) throw new Error('Missing decline code. Example: paydecline explain 05 --mac 03');
    const res = explainDecline({
      code,
      provider: str('provider') as ProviderId | undefined,
      network: str('network') as 'visa' | 'mastercard' | 'amex' | 'discover' | 'jcb' | 'unionpay' | undefined,
      mastercard_mac: str('mac'),
      avs_code: str('avs'),
      cvv_code: str('cvv'),
      three_ds_status: str('3ds-status'),
      three_ds_reason: str('3ds-reason'),
      three_ds_cancel: str('3ds-cancel'),
      eci: str('eci'),
      card_type: str('card-type') as 'credit' | 'debit' | 'prepaid' | 'virtual' | 'commercial' | 'unknown' | undefined,
      region: str('region') as 'US' | 'EEA' | 'UK' | 'APAC' | 'LATAM' | 'GLOBAL' | undefined,
      cross_border: bool('cross-border') ? true : undefined,
      new_card: bool('new-card') ? true : undefined,
      zero_issuer_record: bool('zero-issuer-record') ? true : undefined,
      shared_balance_pool: bool('shared-pool') ? true : undefined,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'translate') {
    const code = positional[0] ?? str('code');
    const from = str('from') as ProviderId | undefined;
    if (!code || !from) throw new Error('Usage: paydecline translate <code> --from <provider> [--to a,b]');
    const toRaw = str('to');
    const res = translateCode({
      code,
      source_provider: from,
      target_providers: toRaw ? (toRaw.split(',').map((s) => s.trim()) as ProviderId[]) : undefined,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'retry') {
    const code = positional[0] ?? str('code');
    if (!code) throw new Error('Usage: paydecline retry <code> [--provider visa] [--mac 03]');
    const res = checkRetryPolicy({
      code,
      provider: str('provider') as ProviderId | undefined,
      network: str('network') as 'visa' | 'mastercard' | 'amex' | 'discover' | 'jcb' | 'unionpay' | undefined,
      mastercard_mac: str('mac'),
      transaction_type: str('type') as 'CIT' | 'MIT' | 'unknown' | undefined,
      attempts_last_24h: Number(str('24h') ?? 1),
      attempts_last_30d: Number(str('30d') ?? 1),
      region: (str('region') as 'US' | 'EEA' | 'UK' | 'APAC' | 'LATAM' | 'GLOBAL') ?? 'GLOBAL',
      cross_border: bool('cross-border'),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'address') {
    const res = validateBillingAddress({
      street_line1: str('street') ?? '',
      street_line2: str('street2'),
      city: str('city') ?? '',
      state_or_province: str('state'),
      postal_code: str('postal') ?? '',
      country_code: str('country') ?? '',
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'buffer') {
    const res = calculateAuthBuffer({
      amount: Number(str('amount') ?? 0),
      billing_currency: str('billing-currency') ?? str('billing') ?? 'USD',
      card_currency: str('card-currency') ?? str('card') ?? 'USD',
      scenario: (str('scenario') as 'ai_api_usage' | 'saas_subscription' | 'ad_platform_threshold' | 'cloud_infrastructure' | 'app_store_digital' | 'ecommerce_general') ?? 'saas_subscription',
      issuer_fx_fee_pct: Number(str('fx-fee') ?? 1.5),
      sales_tax_or_vat_pct: Number(str('tax') ?? 0),
      existing_pending_holds: Number(str('pending') ?? 0),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'audit-log') {
    const file = positional[0];
    if (!file) throw new Error('Usage: paydecline audit-log <file.json|file.jsonl> [--provider stripe]');
    const raw = readFileSync(file, 'utf8');
    const { sanitized, redactedCount } = redactPotentialPans(raw);
    const provider = str('provider') as ProviderId | undefined;
    let records: Array<Record<string, unknown>> = [];
    const trimmed = sanitized.trim();
    if (trimmed.startsWith('[')) {
      records = JSON.parse(trimmed) as Array<Record<string, unknown>>;
    } else {
      records = trimmed
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    }

    const countsByCanonical: Record<string, number> = {};
    let retryableCount = 0;
    let hardStopCount = 0;
    let unmatched = 0;

    for (const rec of records) {
      const code = String(
        rec.decline_code ?? rec.response_code ?? rec.refusalReasonCode ?? rec.code ?? ''
      );
      if (!code) {
        unmatched += 1;
        continue;
      }
      const d = explainDecline({
        code,
        provider: (rec.provider as ProviderId | undefined) ?? provider,
        mastercard_mac: rec.mastercard_mac ? String(rec.mastercard_mac) : undefined,
      });
      if (!d.matched || !d.effective_diagnosis) {
        unmatched += 1;
        continue;
      }
      const cid = d.effective_diagnosis.canonical_id;
      countsByCanonical[cid] = (countsByCanonical[cid] ?? 0) + 1;
      if (d.effective_diagnosis.retryable) retryableCount += 1;
      else hardStopCount += 1;
    }

    console.log(
      JSON.stringify(
        {
          total_records: records.length,
          pans_automatically_redacted: redactedCount,
          retryable_count: retryableCount,
          hard_stop_or_fix_count: hardStopCount,
          unmatched_count: unmatched,
          breakdown_by_canonical: Object.entries(countsByCanonical)
            .sort((a, b) => b[1] - a[1])
            .map(([canonical_id, count]) => ({ canonical_id, count })),
        },
        null,
        2
      )
    );
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

try {
  main();
} catch (err) {
  console.error('[paydecline] error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
