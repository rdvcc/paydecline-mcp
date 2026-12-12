import { describe, expect, it } from 'vitest';
import { explainDecline } from '../src/engine/explain.js';
import { translateCode } from '../src/engine/translate.js';
import { checkRetryPolicy } from '../src/engine/retry.js';
import { loadDataset } from '../src/engine/index-loader.js';

describe('Dataset Scale & Structural Integrity', () => {
  it('loads 59 canonical reasons, 17 providers, 700+ entries, and 18 composite rules', () => {
    const ds = loadDataset();
    expect(ds.stats.canonical_count).toBe(59);
    expect(ds.stats.provider_count).toBe(17);
    expect(ds.stats.provider_entry_count).toBeGreaterThanOrEqual(700);
    expect(ds.stats.composite_rule_count).toBe(18);
  });
});

describe('Golden Composite & Collision Guard Scenarios (45+ Cases)', () => {
  // 1-5: Mastercard MAC overrides
  it('01: DE39 05 + Mastercard MAC 03 overrides to zero-retry immediate fine hard stop', () => {
    const r = explainDecline({ code: '05', provider: 'mastercard', mastercard_mac: '03' });
    expect(r.matched).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe('do_not_retry_hard_block');
    expect(r.effective_diagnosis?.retryable).toBe(false);
    expect(r.effective_diagnosis?.penalty_risk).toBe('immediate');
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'mc_mac_03_overrides_soft_decline')).toBe(true);
  });

  it('02: DE39 51 + Mastercard MAC 21 overrides to recurring_canceled zero-retry', () => {
    const r = explainDecline({ code: '51', provider: 'mastercard', mastercard_mac: '21' });
    expect(r.effective_diagnosis?.canonical_id).toBe('recurring_canceled');
    expect(r.effective_diagnosis?.retryable).toBe(false);
    expect(r.effective_diagnosis?.max_recommended_attempts).toBe(0);
  });

  it('03: Mastercard MAC 40 is informational: a 05 decline stays do_not_honor', () => {
    const r = explainDecline({ code: '05', provider: 'mastercard', mastercard_mac: '40' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'mc_mac_40_41_prepaid_virtual_block')).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe('do_not_honor');
  });

  it('04: Mastercard MAC 41 is informational: the DE39 code still decides (57 stays 57)', () => {
    const r = explainDecline({ code: '57', provider: 'mastercard', mastercard_mac: '41' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'mc_mac_40_41_prepaid_virtual_block')).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe('transaction_not_permitted_cardholder');
  });

  it.each(['40', '41'])('04b: approval 00 + MAC %s is still an approval (never re-diagnosed as a decline)', (mac) => {
    const r = explainDecline({ code: '00', provider: 'mastercard', mastercard_mac: mac });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'mc_mac_40_41_prepaid_virtual_block')).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe('approved');
    expect(r.effective_diagnosis?.decline_class).toBe('approved');
    const p = checkRetryPolicy({ code: '00', provider: 'mastercard', network: 'mastercard', mastercard_mac: mac });
    expect(p.decision_code).toBe('NO_RETRY_NEEDED_APPROVED');
  });

  it('05: Mastercard MAC 43 recognizes reloadable multi-use virtual card', () => {
    const r = explainDecline({ code: '51', provider: 'mastercard', mastercard_mac: '43' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'mc_mac_43_multiuse_virtual_context')).toBe(true);
  });

  it.each([
    ['24', 1],
    ['25', 24],
    ['26', 48],
    ['27', 96],
    ['28', 144],
    ['29', 192],
    ['30', 240],
  ])('06-12: Mastercard timed MAC %s enforces >= %ih cooldown', (mac, expectedHours) => {
    const p = checkRetryPolicy({ code: '91', provider: 'mastercard', network: 'mastercard', mastercard_mac: mac });
    expect(p.allowed_to_retry).toBe(true);
    expect(p.decision_code).toBe('RETRY_AFTER_COOLDOWN');
    expect(p.by_network.mastercard?.min_wait_hours).toBeGreaterThanOrEqual(expectedHours);
  });

  // 13-17: Cross-Network Collision Guards
  it('13: Discover AVS A triggers inverted-meaning collision warning', () => {
    const r = explainDecline({ code: 'A', provider: 'avs', network: 'discover' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'discover_avs_inversion_guard')).toBe(true);
    expect(r.collision_warnings.some((w) => w.network_scope.includes('discover'))).toBe(true);
  });

  it('14: Discover AVS Y triggers inverted-meaning collision warning', () => {
    const r = explainDecline({ code: 'Y', provider: 'avs', network: 'discover' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'discover_avs_inversion_guard')).toBe(true);
  });

  it('15: Amex AVS F triggers cardholder-name collision warning', () => {
    const r = explainDecline({ code: 'F', provider: 'avs', network: 'amex' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'amex_avs_name_collision_guard')).toBe(true);
  });

  it('16: EMV 3DS2 transStatusReason 81 triggers Visa vs Mastercard collision guard', () => {
    const r = explainDecline({ code: 'reason:81', provider: 'emv_3ds2', network: 'visa' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'threeds_reason_81_visa_vs_mc_collision')).toBe(true);
    expect(r.collision_warnings.length).toBeGreaterThan(0);
  });

  it('17: ECI 06 triggers Visa vs Mastercard liability shift collision guard', () => {
    const r = explainDecline({ code: '05', provider: 'visa', network: 'visa', eci: '06' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'eci_06_visa_vs_mc_liability_collision')).toBe(true);
  });

  // 18-23: Secondary signal re-attribution & positive-code guards
  it('18: DE39 05 + AVS N points at the billing address first without claiming it is the cause', () => {
    const r = explainDecline({ code: '05', provider: 'visa', avs_code: 'N' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'dnh_with_avs_fail_reattribution')).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe('do_not_honor');
    expect(r.effective_diagnosis?.owner).toBe('cardholder');
    expect(r.effective_diagnosis?.retry_strategy).toBe('after_data_fix');
  });

  it('19: Stripe do_not_honor + CVV N points at the security code first without claiming it is the cause', () => {
    const r = explainDecline({ code: 'do_not_honor', provider: 'stripe', cvv_code: 'N' });
    const rule = r.composite_rules_triggered.find((x) => x.rule_id === 'dnh_with_cvv_fail_reattribution');
    expect(rule).toBeDefined();
    expect(r.effective_diagnosis?.canonical_id).toBe('do_not_honor');
    expect(r.effective_diagnosis?.owner).toBe('cardholder');
    expect(r.effective_diagnosis?.retry_strategy).toBe('after_data_fix');
    expect(rule!.explanation).toContain('not as a confirmed cause');
    expect(rule!.title).not.toMatch(/Re-Attributed/i);
  });

  it.each(['UNAVAILABLE', 'U', 'G'])('20: approved 00 + AVS %s stays an approval and points at a possible merchant auto-void', (avs) => {
    const r = explainDecline({ code: '00', provider: 'visa', avs_code: avs });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'approved_00_avs_unavailable_autovoid')).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe('approved');
    expect(r.effective_diagnosis?.decline_class).toBe('approved');
    expect(r.effective_diagnosis?.owner).toBe('merchant_risk');
    expect(checkRetryPolicy({ code: '00', provider: 'visa' }).decision_code).toBe('NO_RETRY_NEEDED_APPROVED');
  });

  it('21: DE39 85 is recognized as positive $0 Account Verification Approved (NOT a decline)', () => {
    const r = explainDecline({ code: '85', provider: 'visa' });
    expect(r.effective_diagnosis?.canonical_id).toBe('account_verification_approved');
    expect(r.effective_diagnosis?.decline_class).toBe('approved');
    const p = checkRetryPolicy({ code: '85', provider: 'visa' });
    expect(p.decision_code).toBe('NO_RETRY_NEEDED_APPROVED');
  });

  it('22: DE39 10 is recognized as partial_approval with prepaid auto-reversal pitfall', () => {
    const r = explainDecline({ code: '10', provider: 'visa' });
    expect(r.effective_diagnosis?.canonical_id).toBe('partial_approval');
    expect(r.virtual_prepaid_pitfalls?.scenarios[0]?.scenario_id).toBe('partial_approval_auto_reversal_trap');
  });

  it('23: UnionPay A6 (successful transaction with fault) is an approval, not a decline', () => {
    const r = explainDecline({ code: 'A6', provider: 'discover_jcb_upi', network: 'unionpay' });
    expect(r.effective_diagnosis?.canonical_id).toBe('approved');
    expect(r.primary_entry?.description).toContain('Treat as approved');
  });

  // 24-32: Regional SCA, Virtual/Prepaid, and 2025-2026 New Codes
  it('24: Mastercard code 65 in the EEA disambiguates to PSD2 sca_required', () => {
    const r = explainDecline({ code: '65', provider: 'mastercard', region: 'EEA' });
    expect(r.primary_entry?.primary_canonical_id).toBe('velocity_limit_exceeded');
    expect(r.effective_diagnosis?.canonical_id).toBe('sca_required');
    expect(r.effective_diagnosis?.retry_strategy).toBe('after_sca_challenge');
    const iso = explainDecline({ code: '65', provider: 'iso8583_de39_1987', network: 'mastercard', region: 'UK' });
    expect(iso.effective_diagnosis?.canonical_id).toBe('sca_required');
  });

  it('24b: the EEA 65 rule is Mastercard-only: Visa 65 in the EEA stays a frequency limit (Visa uses 1A for SCA)', () => {
    const v = explainDecline({ code: '65', provider: 'visa', region: 'EEA' });
    expect(v.composite_rules_triggered.some((x) => x.rule_id === 'code_65_eea_sca_disambiguation')).toBe(false);
    expect(v.effective_diagnosis?.canonical_id).toBe('velocity_limit_exceeded');
    const noNetwork = explainDecline({ code: '65', provider: 'iso8583_de39_1987', region: 'EEA' });
    expect(noNetwork.effective_diagnosis?.canonical_id).toBe('velocity_limit_exceeded');
    const ck = explainDecline({ code: '20065', provider: 'checkout_com', network: 'visa', region: 'EEA' });
    expect(ck.effective_diagnosis?.canonical_id).not.toBe('sca_required');
  });

  it('25: Code 65 in US stays velocity_limit_exceeded', () => {
    const r = explainDecline({ code: '65', provider: 'iso8583_de39_1987', network: 'mastercard', region: 'US' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'code_65_eea_sca_disambiguation')).toBe(false);
    expect(r.effective_diagnosis?.canonical_id).toBe('velocity_limit_exceeded');
  });

  it('26: 3DS2 challengeCancel 05 isolates browser popup/iframe blocker', () => {
    const r = explainDecline({ code: '11', provider: 'adyen', three_ds_cancel: '05' });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'threeds_cancel_05_popup_blocker')).toBe(true);
  });

  it('27: Cross-border prepaid code 51 triggers FX + Hold buffer rule', () => {
    const r = explainDecline({ code: '51', provider: 'visa', card_type: 'virtual', cross_border: true });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'insufficient_funds_virtual_cross_border_buffer')).toBe(true);
  });

  it('28: Shared balance pool card code 51 triggers master-pool vs per-card cap rule', () => {
    const r = explainDecline({ code: 'insufficient_funds', provider: 'stripe', shared_balance_pool: true });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'shared_pool_vs_standalone_prepaid_limit')).toBe(true);
  });

  it('29: Newly issued card code 54 triggers MM/YY autofill overwrite rule', () => {
    const r = explainDecline({ code: '54', provider: 'visa', new_card: true });
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'new_card_code_54_autofill_trap')).toBe(true);
  });

  it('30: Zero issuer authorization record pinpoints pre-network merchant risk block', () => {
    const r = explainDecline({ code: 'generic_decline', provider: 'stripe', zero_issuer_record: true });
    expect(r.effective_diagnosis?.owner).toBe('merchant_risk');
    expect(r.composite_rules_triggered.some((x) => x.rule_id === 'zero_issuer_record_ghost_decline')).toBe(true);
  });

  it('31: Visa 5C, 9G (2025-04-11), 83 (2026-07-25) and Z5 (2026-10-24) resolve as corrected', () => {
    const c5 = explainDecline({ code: '5C', provider: 'visa' });
    expect(c5.effective_diagnosis?.canonical_id).toBe('transaction_not_permitted_cardholder');
    expect(c5.primary_entry?.effective_date).toBe('2025-04-11');
    expect(explainDecline({ code: '9G', provider: 'visa' }).primary_entry?.label).toContain('Blocked by Cardholder');
    const c83 = explainDecline({ code: '83', provider: 'visa' });
    expect(c83.effective_diagnosis?.canonical_id).toBe('suspected_fraud');
    expect(c83.primary_entry?.effective_date).toBe('2026-07-25');
    const z5 = explainDecline({ code: 'Z5', provider: 'visa' });
    expect(z5.primary_entry?.label).toContain('Amount Not Supported');
    expect(z5.primary_entry?.visa_retry_category).toBe(4);
  });

  it('31b: other Visa codes carry no fabricated effective_date, and fabricated codes are gone', () => {
    expect(explainDecline({ code: '05', provider: 'visa' }).primary_entry?.effective_date).toBeUndefined();
    expect(loadDataset().forwardIndex['visa']?.['30']).toBeUndefined();
    for (const c of ['07', '19', '59']) expect(loadDataset().forwardIndex['mastercard']?.[c]).toBeUndefined();
    for (const c of ['129', '182']) expect(loadDataset().forwardIndex['amex']?.[c]).toBeUndefined();
  });

  it('32: Mastercard codes 46 & 72 resolve accurately and carry no unsourced effective date', () => {
    const c46 = explainDecline({ code: '46', provider: 'mastercard' });
    const c72 = explainDecline({ code: '72', provider: 'mastercard' });
    expect(c46.effective_diagnosis?.canonical_id).toBe('account_closed');
    expect(c72.effective_diagnosis?.canonical_id).toBe('card_not_activated');
    for (const d of [c46, c72]) {
      expect(d.primary_entry?.effective_date).toBeUndefined();
      expect(d.primary_entry?.provenance.sources.some((s) => s.url.includes('checkout.com/merchant-communications'))).toBe(false);
    }
  });

  // 33-42: Cross-gateway resolution & bidirectional translation
  it.each([
    ['stripe', 'authentication_required', 'sca_required'],
    ['adyen', '38', 'sca_required'],
    ['braintree', '2099', 'sca_required'],
    ['checkout_com', '20154', 'sca_required'],
    ['paypal', '5650', 'sca_required'],
    ['paddle', 'prepaid_card_not_supported', 'prepaid_or_virtual_card_not_supported'],
    ['square', 'INSUFFICIENT_FUNDS', 'insufficient_funds'],
    ['amex', '189', 'invalid_merchant'],
    ['iso8583_de39_2023', '1067', 'sca_required'],
    ['adyen', '46', 'excessive_retry_blocked'],
  ] as const)('33-42: %s code "%s" resolves to canonical "%s"', (provider, code, expectedCanonical) => {
    const r = explainDecline({ code, provider });
    expect(r.matched).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe(expectedCanonical);
  });

  it('43: Bidirectional translation maps Stripe authentication_required to Visa 1A, Adyen 38, Braintree 2099, Checkout 20154, PayPal 5650 (not MC 65, which is only SCA in the EEA/UK)', () => {
    const t = translateCode({
      code: 'authentication_required',
      source_provider: 'stripe',
      target_providers: ['visa', 'mastercard', 'adyen', 'braintree', 'checkout_com', 'paypal'],
    });
    expect(t.matched).toBe(true);
    expect(t.canonical_id).toBe('sca_required');
    expect(t.translations['visa']?.some((x) => x.code === '1A')).toBe(true);
    expect(t.translations['mastercard']?.some((x) => x.code === '65') ?? false).toBe(false);
    expect(t.translations['adyen']?.some((x) => x.code === '38')).toBe(true);
    expect(t.translations['braintree']?.some((x) => x.code === '2099')).toBe(true);
    expect(t.translations['checkout_com']?.some((x) => x.code === '20154')).toBe(true);
    expect(t.translations['paypal']?.some((x) => x.code === '5650')).toBe(true);
  });

  // 44-49: Retry policy edge cases (Visa and Mastercard are evaluated separately)
  it('44: Visa Cat 1 code 57 returns STOP_FEE_RISK with $0.25 cross-border fee', () => {
    const p = checkRetryPolicy({ code: '57', provider: 'visa', network: 'visa', cross_border: true });
    expect(p.allowed_to_retry).toBe(false);
    expect(p.decision_code).toBe('STOP_FEE_RISK');
    expect(Object.keys(p.by_network)).toEqual(['visa']);
    expect(p.by_network.visa?.fee_exposure).toContain('$0.25');
  });

  it('44b: Visa Cat 1 domestic fee is $0.10 and the wording is a fee, not a fine', () => {
    const p = checkRetryPolicy({ code: '57', provider: 'visa', network: 'visa' });
    expect(p.by_network.visa?.fee_exposure).toContain('$0.10');
    expect(p.by_network.visa?.fee_exposure).not.toMatch(/fine/i);
  });

  it('44c: Mastercard MAC 03/21 fee tier is US $0.03 / EU €0.50, charged when a retry is declined again', () => {
    for (const mac of ['03', '21']) {
      const p = checkRetryPolicy({ code: '05', provider: 'mastercard', network: 'mastercard', mastercard_mac: mac });
      expect(p.decision_code).toBe('STOP_FEE_RISK');
      const mc = p.by_network.mastercard!;
      expect(mc.fee_exposure).toContain('$0.03');
      expect(mc.fee_exposure).toContain('€0.50');
      expect(mc.fee_exposure).not.toContain('€0.55');
      expect(mc.fee_exposure).toContain('declined again');
      expect(p.by_network.visa).toBeUndefined();
    }
  });

  it('44d: an ordinary Mastercard hard decline (lost card 41, no MAC) is "not recommended", not an immediate fee or 0-retry rule', () => {
    for (const p of [
      checkRetryPolicy({ code: '41', provider: 'mastercard', network: 'mastercard' }),
      // provider "mastercard" implies the network even when the caller omits it
      checkRetryPolicy({ code: '41', provider: 'mastercard' }),
    ]) {
      expect(p.allowed_to_retry).toBe(false);
      expect(p.decision_code).toBe('STOP_NOT_RECOMMENDED');
      const mc = p.by_network.mastercard!;
      expect(mc.fee_exposure).toContain('No Mastercard fee specific to this code');
      expect(JSON.stringify(mc)).not.toMatch(/Visa|Category|Cat \d|0 retries|immediate/i);
    }
  });

  it("44e: the code's own Visa category wins over the canonical category (5C and N3 are Cat 2, not Cat 1)", () => {
    for (const code of ['5C', 'N3']) {
      const d = explainDecline({ code, provider: 'visa' });
      expect(d.primary_entry?.visa_retry_category).toBe(2);
      expect(d.canonical?.retry_guidance.network_limits.visa.category).toBe(1);
      const p = checkRetryPolicy({ code, provider: 'visa', network: 'visa', cross_border: true });
      expect(p.by_network.visa?.reasons.join(' ')).not.toContain('Category 1');
      expect(p.by_network.visa?.fee_exposure).toContain('Not a Visa Category 1 code');
      expect(p.decision_code).not.toBe('STOP_FEE_RISK');
    }
  });

  it('44f: Visa 59 (Table 7-2 Cat 2) is never STOP_FEE_RISK, with or without a network', () => {
    const p = checkRetryPolicy({ code: '59', provider: 'visa', network: 'visa' });
    expect(p.allowed_to_retry).toBe(false);
    expect(p.decision_code).toBe('STOP_NOT_RECOMMENDED');
    expect(p.by_network.visa?.fee_exposure).toContain('Not a Visa Category 1 code');
    const q = checkRetryPolicy({ code: '59' });
    expect(q.network).toBeNull();
    for (const d of Object.values(q.by_network)) expect(d.decision_code).not.toBe('STOP_FEE_RISK');
  });

  it('44g: without a network, Visa and Mastercard are evaluated separately and neither quotes the other', () => {
    const p = checkRetryPolicy({ code: '05', provider: 'iso8583_de39_1987' });
    expect(p.network).toBeNull();
    expect(Object.keys(p.by_network).sort()).toEqual(['mastercard', 'visa']);
    const mc = JSON.stringify(p.by_network.mastercard);
    const visa = JSON.stringify(p.by_network.visa);
    expect(mc).not.toMatch(/\bVisa\b|Category|Table 7-2/);
    expect(visa).not.toMatch(/Mastercard|\bMAC\b/);
    // Visa has no 24-hour limit; Mastercard does
    expect(p.by_network.visa?.remaining_safe_attempts_24h).toBeNull();
    expect(p.by_network.mastercard?.remaining_safe_attempts_24h).toBe(9);
  });

  it('45: Visa soft code 51 stops at the conservative 15/30d ceiling with a self-consistent answer', () => {
    const p = checkRetryPolicy({
      code: '51',
      network: 'visa',
      transaction_type: 'MIT',
      attempts_last_30d: 16,
      cross_border: true,
    });
    expect(p.allowed_to_retry).toBe(false);
    expect(p.decision_code).toBe('STOP_LIMIT_REACHED');
    const v = p.by_network.visa!;
    expect(v.min_wait_hours).toBeNull();
    expect(v.remaining_safe_attempts_30d).toBe(0);
    expect(v.remaining_safe_attempts_24h).toBeNull();
    expect(v.fee_exposure).toContain('$0.25');
    expect(JSON.stringify(v)).not.toContain('720');
  });

  it('46: Mastercard soft code 51 stops at 10 attempts/24h TPE ceiling and reports no remaining attempts', () => {
    const p = checkRetryPolicy({ code: '51', provider: 'mastercard', network: 'mastercard', attempts_last_24h: 10 });
    expect(p.allowed_to_retry).toBe(false);
    expect(p.decision_code).toBe('STOP_LIMIT_REACHED');
    expect(p.by_network.mastercard?.remaining_safe_attempts_24h).toBe(0);
    expect(p.by_network.mastercard?.remaining_safe_attempts_30d).toBe(0);
  });

  it('47: Visa 1A returns STEP_UP_SCA_REQUIRED (never blind retry)', () => {
    const p = checkRetryPolicy({ code: '1A', provider: 'visa', network: 'visa', transaction_type: 'CIT' });
    expect(p.decision_code).toBe('STEP_UP_SCA_REQUIRED');
    expect(p.by_network.visa?.min_wait_hours).toBe(0);
  });

  it('47b: transaction_type defaults to unknown (not MIT) and the guidance covers both CIT and MIT', () => {
    const p = checkRetryPolicy({ code: '1A', provider: 'visa', network: 'visa' });
    expect(p.transaction_type).toBe('unknown');
    expect(p.by_network.visa?.recommended_next_step).toContain('CIT');
    expect(p.by_network.visa?.recommended_next_step).toContain('MIT');
    expect(p.notes.some((n) => n.includes('transaction_type not given'))).toBe(true);
  });

  it('48: Natural-language gateway error fuzzy lookup matches CVV mismatch', () => {
    const r = explainDecline({ code: 'CVV2 Verification Failure' });
    expect(r.matched).toBe(true);
    expect(r.effective_diagnosis?.canonical_id).toBe('cvv_mismatch');
  });

  it('49: Unknown code returns clean unmatched response with fallback reference links', () => {
    const r = explainDecline({ code: 'totally_nonexistent_xyz_99999' });
    expect(r.matched).toBe(false);
    expect(r.reference_urls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Review regressions (2026-12-12): MAC scope, approvals, regions, mappings', () => {
  it('R1: MAC is Mastercard-only: a Visa (or Amex) 05 with MAC 03 is not hard-stopped and says the MAC was ignored', () => {
    for (const input of [
      { code: '05', network: 'visa' as const, mastercard_mac: '03' },
      { code: '05', provider: 'visa' as const, mastercard_mac: '03' },
      { code: '05', provider: 'amex' as const, mastercard_mac: '21' },
    ]) {
      const r = explainDecline(input);
      expect(r.composite_rules_triggered.some((x) => x.rule_id.startsWith('mc_mac_'))).toBe(false);
      expect(r.effective_diagnosis?.retry_strategy).not.toBe('never');
      expect(r.context.mastercard_mac_ignored).toBe(true);
      expect(r.notes.join(' ')).toContain('MAC is a Mastercard-only field');
    }
    const p = checkRetryPolicy({ code: '05', network: 'visa', mastercard_mac: '03' });
    expect(p.decision_code).not.toBe('STOP_FEE_RISK');
    expect(p.by_network.mastercard).toBeUndefined();
    expect(p.notes.join(' ')).toContain('MAC is a Mastercard-only field');
  });

  it('R2: with no network given, a MAC is read as Mastercard', () => {
    const r = explainDecline({ code: '05', mastercard_mac: '03' });
    expect(r.context.network).toBe('mastercard');
    expect(r.context.network_source).toBe('mastercard_mac');
    expect(r.effective_diagnosis?.canonical_id).toBe('do_not_retry_hard_block');
    const p = checkRetryPolicy({ code: '05', mastercard_mac: '21' });
    expect(p.network).toBe('mastercard');
    expect(Object.keys(p.by_network)).toEqual(['mastercard']);
  });

  it.each([
    [{ mastercard_mac: '03' }],
    [{ mastercard_mac: '21' }],
    [{ mastercard_mac: '29' }],
    [{ mastercard_mac: '40' }],
    [{ three_ds_cancel: '05' }],
  ])('R3: an approval (00) stays an approval with %o: no class/retry change and no new-payment-method message', (extra) => {
    const r = explainDecline({ code: '00', provider: 'mastercard', ...extra });
    const plain = explainDecline({ code: '00', provider: 'mastercard' });
    const base = plain.effective_diagnosis!;
    const eff = r.effective_diagnosis!;
    expect(eff.canonical_id).toBe('approved');
    expect(eff.decline_class).toBe('approved');
    expect(eff.retryable).toBe(base.retryable);
    expect(eff.retry_strategy).toBe(base.retry_strategy);
    expect(eff.max_recommended_attempts).toBe(base.max_recommended_attempts);
    expect(r.end_user_message?.en).toBe(plain.end_user_message?.en);
    for (const rule of r.composite_rules_triggered) {
      if (rule.effect === 'advisory_only') {
        expect(rule.action_steps.join(' ')).not.toMatch(/different payment method|another payment method|new card/i);
      }
    }
    expect(checkRetryPolicy({ code: '00', provider: 'mastercard', ...extra }).decision_code).toBe('NO_RETRY_NEEDED_APPROVED');
  });

  it('R3b: approvals mapped from other codes (08, 10, 11, 85) are protected the same way', () => {
    for (const [code, provider] of [
      ['08', 'mastercard'],
      ['10', 'mastercard'],
      ['11', 'iso8583_de39_1987'],
      ['85', 'mastercard'],
    ] as const) {
      const r = explainDecline({ code, provider, mastercard_mac: '03' });
      expect(['approved', 'approved_conditional']).toContain(r.effective_diagnosis?.decline_class);
      expect(r.composite_rules_triggered.find((x) => x.rule_id === 'mc_mac_03_overrides_soft_decline')?.effect).toBe('advisory_only');
    }
  });

  it('R4: Mastercard 65 is a count limit by default and SCA only in the EEA/UK', () => {
    const us = explainDecline({ code: '65', network: 'mastercard', region: 'US' });
    expect(us.primary_entry?.provider).toBe('mastercard');
    expect(us.effective_diagnosis?.canonical_id).toBe('velocity_limit_exceeded');
    expect(us.effective_diagnosis?.retry_strategy).not.toBe('after_sca_challenge');
    const eea = explainDecline({ code: '65', network: 'mastercard', region: 'EEA' });
    expect(eea.effective_diagnosis?.canonical_id).toBe('sca_required');
  });

  it('R5: Visa 1A / 70 outside Europe and CEMEA get a region note; inside they do not', () => {
    for (const code of ['1A', '70']) {
      const us = explainDecline({ code, network: 'visa', region: 'US' });
      expect(us.notes.join(' ')).toMatch(/CEMEA and Europe regions only/);
      const eea = explainDecline({ code, network: 'visa', region: 'EEA' });
      expect(eea.notes.join(' ')).not.toMatch(/regions only/);
      expect(explainDecline({ code, network: 'visa' }).notes.join(' ')).not.toMatch(/regions only/);
    }
  });

  it('R6: Adyen 27 is no longer an exact / lossless do_not_honor target', () => {
    const t = translateCode({ code: '05', source_provider: 'visa', target_providers: ['adyen'] });
    for (const x of t.translations['adyen'] ?? []) {
      if (x.code === '27') expect(x.mapping_confidence).not.toBe('exact');
    }
    expect((t.translations['adyen'] ?? []).some((x) => x.code === '27')).toBe(false);
    const a27 = loadDataset().forwardIndex['adyen']?.['27'];
    expect(a27?.primary_canonical_id).toBe('generic_decline');
    expect(a27?.mapping_confidence).not.toBe('exact');
  });

  it('R7: MAC 42, 3DS reason 89 and challengeCancel 09 are no longer claimed as exact mappings', () => {
    const ds = loadDataset();
    expect(ds.forwardIndex['mastercard_mac']?.['42']?.mapping_confidence).not.toBe('exact');
    expect(ds.forwardIndex['emv_3ds2']?.['reason:89']?.mapping_confidence).toBe('contextual');
    const c09 = ds.forwardIndex['emv_3ds2']?.['cancel:09'];
    expect(c09?.primary_canonical_id).not.toBe('three_ds_authentication_failed');
    expect(c09?.mapping_confidence).not.toBe('exact');
  });

  it('R8: every composite rule carries a primary source or a source note, and MAC rules are Mastercard-only', () => {
    for (const r of loadDataset().compositeRules) {
      expect(r.primary_sources.length > 0 || Boolean(r.source_note)).toBe(true);
      for (const s of r.primary_sources) expect(s.url).not.toContain('rdvcc.com');
      if (r.when.mastercard_macs) expect(r.when.networks).toEqual(['mastercard']);
    }
  });

  it('R9: MAC 03 / 21 wording has no unsourced dates or "regardless of amount", and states the declined-again trigger', () => {
    const ds = loadDataset();
    for (const id of ['mc_mac_03_overrides_soft_decline', 'mc_mac_21_recurring_stop_override']) {
      const r = ds.compositeRules.find((x) => x.rule_id === id)!;
      expect(r.explanation).not.toMatch(/2025|2026|regardless of amount|all amounts/i);
      expect(r.explanation).toContain('declined again with MAC 03 or 21');
    }
    const blob = JSON.stringify(ds.canonical);
    expect(blob).not.toMatch(/regardless of amount|across all amounts|configured for the target merchant category|rather than a single-use card/);
  });

  it('R10: MAC 05 is listed with two sources (18 MACs in total)', () => {
    const mac = loadDataset().forwardIndex['mastercard_mac']!;
    expect(Object.keys(mac).length).toBe(18);
    expect(mac['05']?.provenance.sources.length).toBeGreaterThanOrEqual(2);
  });
});
