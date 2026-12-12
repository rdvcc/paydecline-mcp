#!/usr/bin/env tsx
/**
 * Deterministic compiler:
 *   data/canonical/*.json + data/providers/*.json + data/composite-rules/*.json
 *   -> dist/compiled/index.json + dist/compiled/checksums.sha256 + schemas/*.schema.json (JSON Schema Draft 2020-12)
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  CanonicalDatasetSchema,
  CanonicalReasonSchema,
  type CanonicalReason,
} from '../src/schemas/canonical.js';
import {
  ProviderRegistrySchema,
  ProviderEntrySchema,
  type ProviderEntry,
} from '../src/schemas/provider.js';
import { CompositeRulesFileSchema, CompositeRuleSchema } from '../src/schemas/composite.js';

const ROOT = process.cwd();
const DATA_DIR = resolve(ROOT, 'data');
const OUT_DIR = resolve(ROOT, 'dist/compiled');
const SCHEMAS_DIR = resolve(ROOT, 'schemas');

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(SCHEMAS_DIR, { recursive: true });

// 1. Export JSON Schema Draft 2020-12 artifacts from Zod v4 SSOT
function writeJsonSchema(filename: string, schema: z.ZodType) {
  const js = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  writeFileSync(resolve(SCHEMAS_DIR, filename), JSON.stringify(js, null, 2) + '\n', 'utf8');
}

writeJsonSchema('canonical-reason.schema.json', CanonicalReasonSchema);
writeJsonSchema('canonical-dataset.schema.json', CanonicalDatasetSchema);
writeJsonSchema('provider-entry.schema.json', ProviderEntrySchema);
writeJsonSchema('provider-registry.schema.json', ProviderRegistrySchema);
writeJsonSchema('composite-rule.schema.json', CompositeRuleSchema);
writeJsonSchema('composite-rules-file.schema.json', CompositeRulesFileSchema);

// 2. Load and validate Layer 1: Canonical Reasons
const canonicalRaw = JSON.parse(readFileSync(resolve(DATA_DIR, 'canonical/reasons.json'), 'utf8'));
const canonicalData = CanonicalDatasetSchema.parse(canonicalRaw);
const canonicalMap: Record<string, CanonicalReason> = {};
for (const r of canonicalData.reasons) {
  if (canonicalMap[r.canonical_id]) {
    throw new Error(`Duplicate canonical_id: ${r.canonical_id}`);
  }
  canonicalMap[r.canonical_id] = r;
}

// 3. Load and validate Layer 2: Provider Registries
const providerFiles = readdirSync(resolve(DATA_DIR, 'providers'))
  .filter((f) => f.endsWith('.json'))
  .sort();

const forwardIndex: Record<string, Record<string, ProviderEntry>> = {};
const reverseIndex: Record<string, Record<string, ProviderEntry[]>> = {};
const allEntries: ProviderEntry[] = [];
const providerCounts: Record<string, number> = {};
const statusCounts: Record<string, number> = {};

for (const file of providerFiles) {
  const raw = JSON.parse(readFileSync(resolve(DATA_DIR, 'providers', file), 'utf8'));
  const reg = ProviderRegistrySchema.parse(raw);
  forwardIndex[reg.provider] = {};
  providerCounts[reg.provider] = reg.entries.length;

  for (const entry of reg.entries) {
    if (!canonicalMap[entry.primary_canonical_id]) {
      throw new Error(`Broken primary_canonical_id "${entry.primary_canonical_id}" in ${file}:${entry.code}`);
    }
    for (const sec of entry.secondary_canonical_ids) {
      if (!canonicalMap[sec.canonical_id]) {
        throw new Error(`Broken secondary_canonical_id "${sec.canonical_id}" in ${file}:${entry.code}`);
      }
    }
    forwardIndex[reg.provider]![entry.normalized_code] = entry;
    reverseIndex[entry.primary_canonical_id] ??= {};
    reverseIndex[entry.primary_canonical_id]![reg.provider] ??= [];
    reverseIndex[entry.primary_canonical_id]![reg.provider]!.push(entry);
    allEntries.push(entry);
    statusCounts[entry.provenance.verification_status] = (statusCounts[entry.provenance.verification_status] ?? 0) + 1;
  }
}

// 4. Load and validate Layer 3: Composite Signal Rules
const rulesRaw = JSON.parse(readFileSync(resolve(DATA_DIR, 'composite-rules/rules.json'), 'utf8'));
const rulesData = CompositeRulesFileSchema.parse(rulesRaw);
for (const rule of rulesData.rules) {
  if (rule.overrides.canonical_id && !canonicalMap[rule.overrides.canonical_id]) {
    throw new Error(`Broken rule override canonical_id "${rule.overrides.canonical_id}" in ${rule.rule_id}`);
  }
}

const compiled = {
  schema_version: '1.0.0' as const,
  built_at: new Date().toISOString().slice(0, 10),
  stats: {
    canonical_count: canonicalData.reasons.length,
    provider_count: providerFiles.length,
    provider_entry_count: allEntries.length,
    composite_rule_count: rulesData.rules.length,
    provider_counts: providerCounts,
    verification_status_counts: statusCounts,
  },
  canonical: canonicalMap,
  forwardIndex,
  reverseIndex,
  allEntries,
  compositeRules: rulesData.rules,
};

const indexJson = JSON.stringify(compiled);
const indexPath = resolve(OUT_DIR, 'index.json');
writeFileSync(indexPath, indexJson, 'utf8');

const sha = createHash('sha256').update(indexJson).digest('hex');
writeFileSync(resolve(OUT_DIR, 'checksums.sha256'), `${sha}  index.json\n`, 'utf8');

console.log(
  `[build-index] OK: ${compiled.stats.canonical_count} canonical, ${compiled.stats.provider_entry_count} provider entries across ${compiled.stats.provider_count} providers, ${compiled.stats.composite_rule_count} composite rules (sha256=${sha.slice(0, 12)}...)`
);
