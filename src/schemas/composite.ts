import { z } from 'zod';
import { DeclineClassSchema, OwnerSchema, RetryStrategySchema, SeveritySchema, SourceRefSchema } from './canonical.js';

export const CompositeConditionSchema = z.object({
  canonical_ids: z.array(z.string()).optional(),
  raw_codes: z.array(z.string()).optional(),
  providers: z.array(z.string()).optional(),
  networks: z.array(z.string()).optional(),
  mastercard_macs: z.array(z.string()).optional(),
  avs_codes: z.array(z.string()).optional(),
  cvv_codes: z.array(z.string()).optional(),
  three_ds_status: z.array(z.string()).optional(),
  three_ds_reason: z.array(z.string()).optional(),
  three_ds_cancel: z.array(z.string()).optional(),
  eci_values: z.array(z.string()).optional(),
  card_types: z.array(z.enum(['credit', 'debit', 'prepaid', 'virtual', 'commercial', 'unknown'])).optional(),
  regions: z.array(z.enum(['US', 'EEA', 'UK', 'APAC', 'LATAM', 'GLOBAL'])).optional(),
  cross_border: z.boolean().optional(),
  new_card: z.boolean().optional(),
  zero_issuer_record: z.boolean().optional(),
  shared_balance_pool: z.boolean().optional(),
});

export const CompositeRuleSchema = z.object({
  rule_id: z.string().regex(/^[a-z][a-z0-9_]{3,63}$/),
  priority: z.number().int().min(1).max(1000),
  title: z.string().min(5).max(140),
  when: CompositeConditionSchema,
  overrides: z.object({
    canonical_id: z.string().optional(),
    decline_class: DeclineClassSchema.optional(),
    severity: SeveritySchema.optional(),
    owner: OwnerSchema.optional(),
    retryable: z.boolean().optional(),
    retry_strategy: RetryStrategySchema.optional(),
    max_recommended_attempts: z.number().int().min(0).max(10).optional(),
    penalty_risk: z.enum(['immediate', 'after_limit', 'none']).optional(),
  }),
  explanation: z.string().min(20).max(600),
  action_steps: z.array(z.string().min(8)).min(1).max(6),
  /** Published sources for the codes and rules the rule relies on (network rules, standards, gateway or acquirer docs). */
  primary_sources: z.array(SourceRefSchema).max(4),
  /** Required when primary_sources is empty or covers only part of the rule: what was written for this project. */
  source_note: z.string().min(10).max(300).optional(),
  /** Further reading on rdvcc.com (not a source). */
  reference_url: z.string().url().optional(),
}).refine((r) => r.primary_sources.length > 0 || r.source_note !== undefined, {
  message: 'A composite rule needs at least one primary source or a source_note',
});
export type CompositeRule = z.infer<typeof CompositeRuleSchema>;

export const CompositeRulesFileSchema = z.object({
  schema_version: z.literal('1.0.0'),
  rules: z.array(CompositeRuleSchema).min(10),
});
