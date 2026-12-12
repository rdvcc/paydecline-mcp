import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { validateBillingAddress } from '../src/engine/address.js';
import { calculateAuthBuffer } from '../src/engine/buffer.js';
import { explainDecline } from '../src/engine/explain.js';
import { containsPotentialPan, redactPotentialPans } from '../src/engine/pan-guard.js';
import { createPayDeclineServer } from '../src/mcp/server.js';

describe('Address Format Validator (Strictly Validator, Never Generator)', () => {
  it('50: accepts valid US AVS billing address and extracts numeric street token', () => {
    const res = validateBillingAddress({
      street_line1: '1600 Amphitheatre Pkwy',
      city: 'Mountain View',
      state_or_province: 'CA',
      postal_code: '94043',
      country_code: 'US',
    });
    expect(res.valid_for_avs).toBe(true);
    expect(res.avs_participation).toBe('full_avs');
    expect(res.extracted_avs_signals.street_numeric_tokens).toEqual(['1600']);
  });

  it('51: rejects US address missing building number or invalid state code', () => {
    const res = validateBillingAddress({
      street_line1: 'Main Street',
      city: 'Austin',
      state_or_province: 'TEXAS',
      postal_code: '7870',
      country_code: 'US',
    });
    expect(res.valid_for_avs).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(3);
  });

  it('52: warns on non-AVS international country (SG / HK) about Stripe unavailable Auto-Void', () => {
    const res = validateBillingAddress({
      street_line1: '14 Science Museum Road',
      city: 'Kowloon',
      postal_code: '00000',
      country_code: 'HK',
    });
    expect(res.avs_participation).toBe('partial_or_non_avs');
    expect(res.warnings.some((w) => w.includes('unavailable'))).toBe(true);
  });

  it('53: warns on non-ASCII characters and PO Box', () => {
    const res = validateBillingAddress({
      street_line1: 'PO Box 123 Café Str',
      city: 'Austin',
      state_or_province: 'TX',
      postal_code: '78701',
      country_code: 'US',
    });
    expect(res.warnings.some((w) => w.includes('Non-ASCII'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('PO Box'))).toBe(true);
  });
});

describe('Cross-Border FX & Pre-Auth Hold Buffer Calculator', () => {
  it('54: adds FX spread + issuer FX fee + ad platform hold cushion on EUR->USD ad charge', () => {
    const res = calculateAuthBuffer({
      amount: 100,
      billing_currency: 'EUR',
      card_currency: 'USD',
      scenario: 'ad_platform_threshold',
      issuer_fx_fee_pct: 1.5,
      sales_tax_or_vat_pct: 0,
      existing_pending_holds: 20,
    });
    expect(res.is_cross_currency).toBe(true);
    expect(res.breakdown.estimated_fx_spread_and_fee).toBe(3.5);
    expect(res.recommended_minimum_balance).toBe(123.5);
    expect(res.recommended_safe_balance).toBe(188.5);
  });

  it('55: adds zero FX reserve on same-currency USD->USD subscription with sales tax', () => {
    const res = calculateAuthBuffer({
      amount: 20,
      billing_currency: 'USD',
      card_currency: 'USD',
      scenario: 'saas_subscription',
      issuer_fx_fee_pct: 1.5,
      sales_tax_or_vat_pct: 10,
      existing_pending_holds: 0,
    });
    expect(res.is_cross_currency).toBe(false);
    expect(res.breakdown.estimated_fx_spread_and_fee).toBe(0);
    expect(res.breakdown.estimated_tax_or_vat).toBe(2);
    expect(res.recommended_minimum_balance).toBe(22);
    expect(res.recommended_safe_balance).toBe(24.1);
  });
});

describe('PCI-DSS Zero-PAN Security Guard', () => {
  // Standard RFC/test Luhn-valid synthetic sequence constructed dynamically
  const syntheticLuhn = ['4111', '1111', '1111', '1111'].join('');

  it('58: detects Luhn-valid 16-digit PAN candidate', () => {
    expect(containsPotentialPan(syntheticLuhn)).toBe(true);
    expect(containsPotentialPan('insufficient_funds')).toBe(false);
  });

  it('59: rejects PAN passed into explainDecline before lookup', () => {
    expect(() => explainDecline({ code: syntheticLuhn })).toThrow(/Card-number input guard/i);
  });

  it('60: redacts Luhn-valid PANs in log text cleanly', () => {
    const { sanitized, redactedCount } = redactPotentialPans(`error on ${syntheticLuhn} code 51`);
    expect(redactedCount).toBe(1);
    expect(sanitized).toBe('error on [REDACTED_PAN] code 51');
  });
});

describe('MCP Server E2E Protocol & Latency Benchmarks', () => {
  it('61-65: registers all 5 read-only tools, executes end-to-end over MCP transport, and satisfies latency SLO (<15ms p99)', async () => {
    const server = createPayDeclineServer();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const listed = await client.listTools();
    expect(listed.tools.length).toBe(5);
    expect(listed.tools.map((t) => t.name)).not.toContain('get_ai_payment_compatibility');
    for (const tool of listed.tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }

    const r1 = await client.callTool({
      name: 'explain_decline_code',
      arguments: { code: '05', provider: 'mastercard', mastercard_mac: '03' },
    });
    expect(r1.isError).toBeFalsy();
    const parsed1 = JSON.parse((r1.content as Array<{ text: string }>)[0]!.text);
    expect(parsed1.effective_diagnosis.canonical_id).toBe('do_not_retry_hard_block');

    const r2 = await client.callTool({
      name: 'translate_decline_code',
      arguments: { code: '51', source_provider: 'visa', target_providers: ['stripe', 'adyen', 'paddle'] },
    });
    const parsed2 = JSON.parse((r2.content as Array<{ text: string }>)[0]!.text);
    expect(parsed2.translations.paddle[0].code).toBe('not_enough_balance');

    // Latency benchmark (100 sequential explain calls -> p99 < 15ms)
    const times: number[] = [];
    for (let i = 0; i < 100; i++) {
      const t0 = performance.now();
      explainDecline({ code: '51', provider: 'visa', card_type: 'virtual', cross_border: true });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const p99 = times[98]!;
    expect(p99).toBeLessThan(15);

    await client.close();
    await server.close();
  });
});
