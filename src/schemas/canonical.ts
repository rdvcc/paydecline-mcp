import { z } from 'zod';

export const ProviderIdSchema = z.enum([
  'iso8583_de39_1987',
  'iso8583_de39_2023',
  'visa',
  'mastercard',
  'mastercard_mac',
  'amex',
  'discover_jcb_upi',
  'stripe',
  'adyen',
  'braintree',
  'paypal',
  'checkout_com',
  'square',
  'paddle',
  'avs',
  'cvv2',
  'emv_3ds2',
]);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const CanonicalDomainSchema = z.enum([
  'funds_and_limits',
  'card_lifecycle',
  'fraud_and_risk',
  'auth_and_verification',
  'policy_and_channel',
  'retry_and_lifecycle',
  'network_and_infra',
  'merchant_config',
  'approval_signals',
]);
export type CanonicalDomain = z.infer<typeof CanonicalDomainSchema>;

export const SeveritySchema = z.enum(['info', 'low', 'medium', 'high', 'critical']);
export type Severity = z.infer<typeof SeveritySchema>;

export const DeclineClassSchema = z.enum([
  'soft',
  'hard',
  'auth_required',
  'config',
  'fraud',
  'approved',
  'approved_conditional',
]);
export type DeclineClass = z.infer<typeof DeclineClassSchema>;

export const OwnerSchema = z.enum([
  'issuer',
  'network',
  'merchant_risk',
  'cardholder',
  'processor',
]);
export type Owner = z.infer<typeof OwnerSchema>;

export const RetryStrategySchema = z.enum([
  'never',
  'immediate_once',
  'exponential_backoff',
  'fixed_cooldown',
  'after_data_fix',
  'after_sca_challenge',
  'account_updater_first',
]);
export type RetryStrategy = z.infer<typeof RetryStrategySchema>;

export const SourceRefSchema = z.object({
  title: z.string().min(3).max(160),
  url: z.string().url(),
  /** Version or publication date of the document that was checked (e.g. Visa rules edition). */
  snapshot_ref: z.string().min(4).max(120).optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

/**
 * How an entry was checked (2026-12-12 review):
 *  - official_source:         checked against the code owner's own publication (network, standards body or gateway)
 *  - secondary_sources:       checked against two or more published third-party tables (acquirers, gateways)
 *  - single_secondary_source: only one published third-party source was found; see verification_note
 *  - conflicting_sources:     published sources disagree; see verification_note
 *  - partially_reviewed:      canonical reasons only; retry categories and fee statements were checked,
 *                             the remaining guidance text was written for this project
 */
export const VerificationStatusSchema = z.enum([
  'official_source',
  'secondary_sources',
  'single_secondary_source',
  'conflicting_sources',
  'partially_reviewed',
]);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const ProvenanceSchema = z.object({
  sources: z.array(SourceRefSchema).min(1),
  verification_status: VerificationStatusSchema,
  verification_note: z.string().min(10).max(400).optional(),
  checked_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const RetryGuidanceSchema = z.object({
  retryable: z.boolean(),
  strategy: RetryStrategySchema,
  min_cooldown_seconds: z.number().int().min(0).nullable(),
  recommended_schedule_hours: z.array(z.number().positive()).max(10),
  max_recommended_attempts: z.number().int().min(0).max(10),
  network_limits: z.object({
    visa: z.object({
      category: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).nullable(),
      max_attempts_30d_scheme: z.number().int().min(0),
      max_attempts_30d_conservative: z.number().int().min(0),
      cit_mit_counted_separately: z.boolean(),
      penalty_risk: z.enum(['immediate', 'after_limit', 'none']),
      notes: z.string().max(320),
    }),
    mastercard: z.object({
      max_attempts_24h: z.number().int().min(0),
      max_attempts_30d: z.number().int().min(0),
      mac_override_guidance: z.string().max(320),
      penalty_risk: z.enum(['immediate', 'after_limit', 'none']),
    }),
  }),
  dunning_engineering_note: z.string().min(10).max(520),
});
export type RetryGuidance = z.infer<typeof RetryGuidanceSchema>;

export const VirtualPrepaidPitfallScenarioSchema = z.object({
  scenario_id: z.string().regex(/^[a-z0-9_]+$/),
  title: z.string().min(5).max(120),
  trigger_signals: z.array(z.string().min(3)).min(1),
  root_cause: z.string().min(15).max(600),
  diagnostic_steps: z.array(z.string().min(5)).min(1).max(6),
  resolution_steps: z.array(z.string().min(5)).min(1).max(6),
  common_platforms: z.array(z.string()).default([]),
});
export type VirtualPrepaidPitfallScenario = z.infer<typeof VirtualPrepaidPitfallScenarioSchema>;

export const VirtualPrepaidPitfallsSchema = z.object({
  applies_to_virtual_prepaid: z.boolean(),
  frequency_tier: z.enum(['very_high', 'high', 'medium', 'low', 'none']),
  scenarios: z.array(VirtualPrepaidPitfallScenarioSchema).max(5),
});
export type VirtualPrepaidPitfalls = z.infer<typeof VirtualPrepaidPitfallsSchema>;

export const DeveloperActionSchema = z.object({
  priority: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  action_code: z.string().regex(/^[A-Z0-9_]+$/),
  summary: z.string().min(10).max(200),
  implementation_hint: z.string().min(15).max(500),
});
export type DeveloperAction = z.infer<typeof DeveloperActionSchema>;

export const ReferenceLinkSchema = z.object({
  title: z.string().min(3).max(120),
  url: z.string().url(),
  kind: z.enum(['guide', 'error_page', 'research', 'glossary', 'standard']),
});
export type ReferenceLink = z.infer<typeof ReferenceLinkSchema>;

export const CanonicalReasonSchema = z.object({
  schema_version: z.literal('1.0.0'),
  canonical_id: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  domain: CanonicalDomainSchema,
  title: z.string().min(3).max(100),
  summary: z.string().min(15).max(400),
  severity: SeveritySchema,
  decline_class: DeclineClassSchema,
  owner: OwnerSchema,
  retry_guidance: RetryGuidanceSchema,
  end_user_message: z.object({
    en: z.string().min(10).max(240),
    anti_enumeration_safe: z.boolean(),
  }),
  developer_actions: z.array(DeveloperActionSchema).min(1).max(5),
  virtual_prepaid_pitfalls: VirtualPrepaidPitfallsSchema,
  reference_urls: z.array(ReferenceLinkSchema).min(1).max(6),
  provenance: ProvenanceSchema,
});
export type CanonicalReason = z.infer<typeof CanonicalReasonSchema>;

export const CanonicalDatasetSchema = z.object({
  schema_version: z.literal('1.0.0'),
  reasons: z.array(CanonicalReasonSchema).min(45),
});
