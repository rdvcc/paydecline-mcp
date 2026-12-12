import type { z } from 'zod';
import { CalculateAuthBufferInputSchema } from '../schemas/tools.js';

export type CalculateAuthBufferInput = z.input<typeof CalculateAuthBufferInputSchema>;

/**
 * Scenario profiles. Every number here (cushion %, verification-hold reserve, hold-release window) is a
 * heuristic assumption of this tool, not a figure published by any platform, card network or issuer.
 */
const SCENARIO_PROFILES: Record<
  CalculateAuthBufferInput['scenario'],
  { hold_cushion_pct: number; fixed_verify_hold: number; hold_release_days: string; note: string }
> = {
  ai_api_usage: {
    hold_cushion_pct: 10,
    fixed_verify_hold: 5,
    hold_release_days: '7-14 days',
    note: 'AI API platforms may run small verification authorizations and trigger auto-recharge thresholds when usage spikes.',
  },
  saas_subscription: {
    hold_cushion_pct: 5,
    fixed_verify_hold: 1,
    hold_release_days: '3-7 days',
    note: 'Recurring SaaS renewals may add a small verification authorization alongside tax/VAT adjustments.',
  },
  ad_platform_threshold: {
    hold_cushion_pct: 15,
    fixed_verify_hold: 50,
    hold_release_days: '7-30 days',
    note: 'Ad platforms may place verification or threshold authorizations while earlier charges are still pending; amounts vary by platform and account.',
  },
  cloud_infrastructure: {
    hold_cushion_pct: 12,
    fixed_verify_hold: 5,
    hold_release_days: '7-14 days',
    note: 'Metered cloud billing can combine mid-month overage charges with account verification authorizations.',
  },
  app_store_digital: {
    hold_cushion_pct: 8,
    fixed_verify_hold: 1,
    hold_release_days: '3-10 days',
    note: 'App stores can bundle several small purchases into one delayed charge plus regional tax.',
  },
  ecommerce_general: {
    hold_cushion_pct: 5,
    fixed_verify_hold: 0,
    hold_release_days: '7-30 days',
    note: 'On Visa, a card-absent approval is valid for up to 10 calendar days (30 with an extended-authorization indicator); merchants must reverse unused approvals within 24 hours, but each issuer decides when the hold disappears from the available balance.',
  },
};

export interface AuthBufferResult {
  billing_currency: string;
  card_currency: string;
  is_cross_currency: boolean;
  base_amount: number;
  breakdown: {
    estimated_tax_or_vat: number;
    estimated_fx_spread_and_fee: number;
    scenario_hold_cushion: number;
    verification_hold_reserve: number;
    existing_pending_holds: number;
  };
  recommended_minimum_balance: number;
  recommended_safe_balance: number;
  typical_hold_release_window: string;
  assumptions_notice: string;
  guidance: string[];
  reference_url: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calculateAuthBuffer(rawInput: CalculateAuthBufferInput): AuthBufferResult {
  const input = CalculateAuthBufferInputSchema.parse(rawInput);
  const billCcy = input.billing_currency.toUpperCase();
  const cardCcy = input.card_currency.toUpperCase();
  const isCrossCurrency = billCcy !== cardCcy;
  const profile = SCENARIO_PROFILES[input.scenario];

  const taxAmt = round2(input.amount * (input.sales_tax_or_vat_pct / 100));
  const taxedTotal = input.amount + taxAmt;

  // Heuristic: 2% reserve for exchange-rate movement between authorization and settlement, plus the issuer FX fee
  // supplied by the caller (not a network-defined value)
  const FX_MOVEMENT_RESERVE_PCT = 2.0;
  const fxPct = isCrossCurrency ? input.issuer_fx_fee_pct + FX_MOVEMENT_RESERVE_PCT : 0;
  const fxReserve = round2(taxedTotal * (fxPct / 100));
  const scenarioCushion = round2(taxedTotal * (profile.hold_cushion_pct / 100));
  const verifyHold = profile.fixed_verify_hold;

  const minBalance = round2(taxedTotal + fxReserve + input.existing_pending_holds);
  const safeBalance = round2(minBalance + scenarioCushion + verifyHold);

  const guidance: string[] = [
    profile.note,
    isCrossCurrency
      ? `Cross-currency charge (${billCcy} -> ${cardCcy}): included ${fxPct.toFixed(1)}% reserve (your ${input.issuer_fx_fee_pct}% issuer FX fee + an assumed ${FX_MOVEMENT_RESERVE_PCT}% for exchange-rate movement). Declining Dynamic Currency Conversion (DCC) usually avoids an extra merchant FX markup.`
      : `Same-currency billing (${billCcy}): zero FX spread reserve added; check whether your card program still applies a cross-border fee if merchant country differs from issuer country.`,
    'Prepaid cards are usually declined (typically 51) if the available balance is even $0.01 below the authorization amount; a partial approval (10) is possible only if the merchant requested partial authorization.',
  ];

  return {
    billing_currency: billCcy,
    card_currency: cardCcy,
    is_cross_currency: isCrossCurrency,
    base_amount: round2(input.amount),
    breakdown: {
      estimated_tax_or_vat: taxAmt,
      estimated_fx_spread_and_fee: fxReserve,
      scenario_hold_cushion: scenarioCushion,
      verification_hold_reserve: verifyHold,
      existing_pending_holds: round2(input.existing_pending_holds),
    },
    recommended_minimum_balance: minBalance,
    recommended_safe_balance: safeBalance,
    typical_hold_release_window: `${profile.hold_release_days} (assumption)`,
    assumptions_notice:
      'Cushion percentages, verification-hold reserves, the FX movement reserve and hold-release windows are heuristic assumptions of this calculator, not figures published by platforms, card networks or issuers.',
    guidance,
    reference_url: 'https://rdvcc.com/en/guides/ad-card-balance-data',
  };
}
