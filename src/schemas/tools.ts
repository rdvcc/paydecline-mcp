import { z } from 'zod';
import { ProviderIdSchema } from './canonical.js';

export const ExplainDeclineInputSchema = z.object({
  code: z.string().min(1).max(120).describe(
    'Gateway, card network, ISO 8583, AVS, CVV2, or EMV 3DS2 decline/response code or raw error message string (never pass card numbers/PANs).'
  ),
  provider: ProviderIdSchema.optional().describe(
    'Optional source protocol or gateway namespace to disambiguate colliding codes (e.g. stripe, adyen, visa, mastercard, mastercard_mac, braintree, paypal, checkout_com, square, paddle, avs, cvv2, emv_3ds2).'
  ),
  network: z.enum(['visa', 'mastercard', 'amex', 'discover', 'jcb', 'unionpay']).optional().describe(
    'Optional card network for cross-network collision guards (e.g. Discover AVS inversion, Visa vs Mastercard 3DS2 reason 81 and ECI 06).'
  ),
  mastercard_mac: z.string().max(10).optional().describe(
    'Optional Mastercard Merchant Advice Code (DE48 SE84, e.g. 01, 03, 21, 24-30, 40, 41, 43). Mastercard-only: ignored (with a note) when network or provider names another card network; with no network given, a MAC implies Mastercard.'
  ),
  avs_code: z.string().max(20).optional().describe(
    'Optional AVS result code (e.g. Y, A, Z, N, U, G, unavailable).'
  ),
  cvv_code: z.string().max(20).optional().describe(
    'Optional CVV2/CVC2 result code (e.g. M, N, P, S, U).'
  ),
  three_ds_status: z.string().max(10).optional().describe(
    'Optional EMV 3DS2 transStatus (Y, N, U, A, C, D, R, I, S).'
  ),
  three_ds_reason: z.string().max(10).optional().describe(
    'Optional EMV 3DS2 transStatusReason (01-30 or DS 80-99).'
  ),
  three_ds_cancel: z.string().max(10).optional().describe(
    'Optional EMV 3DS2 challengeCancel code (01-10).'
  ),
  eci: z.string().max(4).optional().describe(
    'Optional Electronic Commerce Indicator (e.g. 05, 06, 07, 02, 01, 00).'
  ),
  card_type: z.enum(['credit', 'debit', 'prepaid', 'virtual', 'commercial', 'unknown']).optional().describe(
    'Optional card funding/form-factor context to activate virtual/prepaid diagnostic trees.'
  ),
  region: z.enum(['US', 'EEA', 'UK', 'APAC', 'LATAM', 'GLOBAL']).optional().describe(
    'Optional merchant/issuer region (e.g. EEA activates PSD2 SCA disambiguation for Mastercard code 65; region-limited codes such as Visa 1A / 70 get a note outside Europe / CEMEA).'
  ),
  cross_border: z.boolean().optional().describe(
    'Whether merchant billing currency/country differs from card issuing currency/country.'
  ),
  new_card: z.boolean().optional().describe(
    'Whether this is a newly issued card (helps diagnose MM/YY autofill mismatch on code 54).'
  ),
  zero_issuer_record: z.boolean().optional().describe(
    'Whether no authorization attempt appears on the card issuer transaction log.'
  ),
  shared_balance_pool: z.boolean().optional().describe(
    'Whether the virtual card draws from a shared account balance pool rather than a standalone prepaid card balance.'
  ),
});

export const TranslateCodeInputSchema = z.object({
  code: z.string().min(1).max(80).describe('Source decline/response code to translate.'),
  source_provider: ProviderIdSchema.describe('Source provider or protocol namespace.'),
  target_providers: z.array(ProviderIdSchema).max(17).optional().describe(
    'Optional subset of target providers/protocols to return; omits to return all mapped targets.'
  ),
});

export const CheckRetryPolicyInputSchema = z.object({
  code: z.string().min(1).max(80).describe('Decline or response code.'),
  provider: ProviderIdSchema.optional().describe('Optional provider/protocol namespace.'),
  network: z.enum(['visa', 'mastercard', 'amex', 'discover', 'jcb', 'unionpay']).optional(),
  mastercard_mac: z.string().max(10).optional().describe(
    'Optional Mastercard Merchant Advice Code (01-05, 21-22, 24-30, 40-43). Mastercard-only: ignored when network or provider names another card network.'
  ),
  transaction_type: z.enum(['CIT', 'MIT', 'unknown']).default('unknown').describe(
    'Customer-Initiated (CIT) or Merchant-Initiated (MIT) transaction. Defaults to unknown, in which case guidance covers both cases where they differ.'
  ),
  attempts_last_24h: z.number().int().min(0).max(500).default(1),
  attempts_last_30d: z.number().int().min(0).max(500).default(1),
  region: z.enum(['US', 'EEA', 'UK', 'APAC', 'LATAM', 'GLOBAL']).default('GLOBAL'),
  cross_border: z.boolean().default(false),
});

export const ValidateBillingAddressInputSchema = z.object({
  street_line1: z.string().min(1).max(200).describe('Primary street address line to validate against AVS formatting norms.'),
  street_line2: z.string().max(200).optional(),
  city: z.string().min(1).max(100),
  state_or_province: z.string().max(60).optional().describe('State/province code (e.g. CA, NY, ON) for US/CA/AU.'),
  postal_code: z.string().min(1).max(32).describe('ZIP or postal code.'),
  country_code: z.string().length(2).describe('ISO 3166-1 alpha-2 country code (e.g. US, GB, CA, HK, SG, DE).'),
});

export const CalculateAuthBufferInputSchema = z.object({
  amount: z.number().positive().max(1_000_000).describe('Expected merchant charge amount in billing currency.'),
  billing_currency: z.string().length(3).default('USD').describe('ISO 4217 billing currency (e.g. USD, EUR, GBP, JPY, SGD).'),
  card_currency: z.string().length(3).default('USD').describe('ISO 4217 card settlement currency.'),
  scenario: z.enum([
    'ai_api_usage',
    'saas_subscription',
    'ad_platform_threshold',
    'cloud_infrastructure',
    'app_store_digital',
    'ecommerce_general',
  ]).describe('Billing scenario to estimate pre-authorization holds, tax variance, and retry cushion.'),
  issuer_fx_fee_pct: z.number().min(0).max(10).default(1.5).describe('Estimated card issuer cross-border/FX fee percentage.'),
  sales_tax_or_vat_pct: z.number().min(0).max(30).default(0).describe('Estimated sales tax or VAT percentage if not included in list price.'),
  existing_pending_holds: z.number().min(0).max(1_000_000).default(0).describe('Amount currently tied up in unsettled temporary holds on the card.'),
});
