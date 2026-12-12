import { z } from 'zod';
import { ProviderIdSchema, ProvenanceSchema } from './canonical.js';

export const MappingConfidenceSchema = z.enum(['exact', 'high', 'moderate', 'contextual']);
export type MappingConfidence = z.infer<typeof MappingConfidenceSchema>;

export const TranslationFidelitySchema = z.enum([
  'lossless',
  'narrowed',
  'broadened',
  'approximate',
]);
export type TranslationFidelity = z.infer<typeof TranslationFidelitySchema>;

export const SecondaryCanonicalSchema = z.object({
  canonical_id: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  condition: z.string().min(4).max(200),
  weight: z.number().min(0.05).max(0.95),
});

export const CollisionWarningSchema = z.object({
  network_scope: z.string().min(2).max(80),
  warning: z.string().min(10).max(320),
});

export const ProviderEntrySchema = z.object({
  provider: ProviderIdSchema,
  code: z.string().min(1).max(80),
  normalized_code: z.string().min(1).max(80),
  sub_protocol: z.string().max(40).optional(),
  label: z.string().min(2).max(140),
  description: z.string().min(10).max(420),
  primary_canonical_id: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  secondary_canonical_ids: z.array(SecondaryCanonicalSchema).default([]),
  mapping_confidence: MappingConfidenceSchema,
  translation_fidelity: TranslationFidelitySchema,
  raw_iso_de39_hint: z.string().max(12).nullable().optional(),
  visa_retry_category: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).nullable().optional(),
  network_scope: z.array(z.string()).default([]),
  region_scope: z.array(z.string()).default([]),
  aliases: z.array(z.string()).default([]),
  collision_warnings: z.array(CollisionWarningSchema).default([]),
  status: z.enum(['active', 'deprecated', 'conditional']).default('active'),
  /** Only set where a reviewer confirmed the code's own start date (not a rule-book edition date). */
  effective_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  provenance: ProvenanceSchema,
});
export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

export const ProviderRegistrySchema = z.object({
  schema_version: z.literal('1.0.0'),
  provider: ProviderIdSchema,
  provider_display_name: z.string().min(2).max(80),
  /** Size of the owner's full published list when known; this registry is a selection, not the full list. */
  official_total: z.number().int().positive().nullable(),
  /** Published lists the reviewers compared this registry against. */
  sources_consulted: z.array(z.string().url()).min(1),
  entries: z.array(ProviderEntrySchema).min(1),
});
export type ProviderRegistry = z.infer<typeof ProviderRegistrySchema>;
