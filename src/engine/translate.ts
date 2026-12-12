import type { z } from 'zod';
import { TranslateCodeInputSchema } from '../schemas/tools.js';
import type { ProviderId } from '../schemas/canonical.js';
import { assertNoPanInput } from './pan-guard.js';
import { loadDataset, lookupProviderEntry } from './index-loader.js';

export type TranslateCodeInput = z.infer<typeof TranslateCodeInputSchema>;

export interface TranslatedTarget {
  code: string;
  label: string;
  mapping_confidence: string;
  translation_fidelity: string;
  visa_retry_category?: number | null;
  collision_warnings: Array<{ network_scope: string; warning: string }>;
}

export interface TranslateCodeResult {
  matched: boolean;
  source_provider: ProviderId;
  source_code: string;
  canonical_id: string | null;
  canonical_title: string | null;
  source_fidelity: string | null;
  translations: Record<string, TranslatedTarget[]>;
  notes: string[];
}

export function translateCode(rawInput: TranslateCodeInput): TranslateCodeResult {
  assertNoPanInput(rawInput, 'translate_decline_code');
  const input = TranslateCodeInputSchema.parse(rawInput);
  const dataset = loadDataset();

  const { exact } = lookupProviderEntry(dataset, input.code, input.source_provider);
  const source = exact[0];
  if (!source) {
    return {
      matched: false,
      source_provider: input.source_provider,
      source_code: input.code,
      canonical_id: null,
      canonical_title: null,
      source_fidelity: null,
      translations: {},
      notes: [`No exact entry found for code "${input.code}" under provider "${input.source_provider}".`],
    };
  }

  const canonical = dataset.canonical[source.primary_canonical_id];
  const revBucket = dataset.reverseIndex[source.primary_canonical_id] ?? {};
  const targets = input.target_providers ?? (Object.keys(revBucket) as ProviderId[]);
  const translations: Record<string, TranslatedTarget[]> = {};

  for (const tp of targets) {
    if (tp === input.source_provider) continue;
    const entries = revBucket[tp];
    if (!entries || entries.length === 0) continue;
    translations[tp] = entries.map((e) => ({
      code: e.code,
      label: e.label,
      mapping_confidence: e.mapping_confidence,
      translation_fidelity: e.translation_fidelity,
      ...(e.visa_retry_category !== undefined ? { visa_retry_category: e.visa_retry_category } : {}),
      collision_warnings: e.collision_warnings,
    }));
  }

  const notes: string[] = [];
  if (source.translation_fidelity === 'broadened') {
    notes.push(
      `Source code "${source.code}" is broadened/multi-meaning. Combine with MAC, AVS, CVV2, or 3DS2 signals via explain_decline_code for highest fidelity.`
    );
  }
  if (source.secondary_canonical_ids.length > 0) {
    notes.push(
      `Secondary contextual canonical mappings exist: ${source.secondary_canonical_ids
        .map((s) => `${s.canonical_id} (${s.condition})`)
        .join('; ')}.`
    );
  }

  return {
    matched: true,
    source_provider: input.source_provider,
    source_code: source.code,
    canonical_id: source.primary_canonical_id,
    canonical_title: canonical?.title ?? null,
    source_fidelity: source.translation_fidelity,
    translations,
    notes,
  };
}
