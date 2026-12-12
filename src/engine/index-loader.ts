import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CanonicalReason, ProviderId } from '../schemas/canonical.js';
import type { ProviderEntry } from '../schemas/provider.js';
import type { CompositeRule } from '../schemas/composite.js';

export interface CompiledDataset {
  schema_version: '1.0.0';
  built_at: string;
  stats: {
    canonical_count: number;
    provider_count: number;
    provider_entry_count: number;
    composite_rule_count: number;
    provider_counts: Record<string, number>;
    verification_status_counts: Record<string, number>;
  };
  canonical: Record<string, CanonicalReason>;
  forwardIndex: Record<string, Record<string, ProviderEntry>>;
  reverseIndex: Record<string, Record<string, ProviderEntry[]>>;
  allEntries: ProviderEntry[];
  compositeRules: CompositeRule[];
}

let cachedDataset: CompiledDataset | null = null;

function resolveCompiledIndexPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../compiled/index.json'),
    resolve(here, '../../dist/compiled/index.json'),
    resolve(process.cwd(), 'dist/compiled/index.json'),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error(
    `Compiled index not found. Run "pnpm run build:data" first. Checked: ${candidates.join(', ')}`
  );
}

export function loadDataset(): CompiledDataset {
  if (cachedDataset) return cachedDataset;
  const raw = readFileSync(resolveCompiledIndexPath(), 'utf8');
  cachedDataset = JSON.parse(raw) as CompiledDataset;
  return cachedDataset;
}

export function normalizeLookupCode(code: string): string {
  return code.trim().toLowerCase().replace(/\s+/g, '_');
}

export function lookupProviderEntry(
  dataset: CompiledDataset,
  code: string,
  provider?: ProviderId,
  network?: string
): { exact: ProviderEntry[]; fuzzy: ProviderEntry[] } {
  const n = normalizeLookupCode(code);
  const exact: ProviderEntry[] = [];

  if (provider) {
    const bucket = dataset.forwardIndex[provider];
    if (bucket) {
      if (bucket[n]) exact.push(bucket[n]);
      // Try sub-protocol prefixes for emv_3ds2 / discover_jcb_upi / braintree / stripe
      const prefixes = [
        network ? `${network}:` : '',
        'status:',
        'reason:',
        'cancel:',
        'gateway:',
        'advice:',
        network ? `eci:${network}:` : '',
      ].filter(Boolean);
      for (const pref of prefixes) {
        const hit = bucket[normalizeLookupCode(`${pref}${code}`)];
        if (hit && !exact.includes(hit)) exact.push(hit);
      }
    }
    if (exact.length === 0) {
      for (const e of dataset.allEntries) {
        if (e.provider !== provider) continue;
        if (e.aliases.some((a) => normalizeLookupCode(a) === n)) {
          exact.push(e);
        }
      }
    }
  } else {
    // Priority order when provider is omitted
    const preferredOrder: ProviderId[] = [
      'stripe',
      'visa',
      'mastercard',
      'iso8583_de39_1987',
      'adyen',
      'braintree',
      'paypal',
      'checkout_com',
      'paddle',
      'square',
      'amex',
      'mastercard_mac',
      'iso8583_de39_2023',
      'discover_jcb_upi',
      'avs',
      'cvv2',
      'emv_3ds2',
    ];
    for (const p of preferredOrder) {
      const bucket = dataset.forwardIndex[p];
      if (!bucket) continue;
      if (bucket[n]) exact.push(bucket[n]);
    }
    if (exact.length === 0) {
      for (const e of dataset.allEntries) {
        if (e.aliases.some((a) => normalizeLookupCode(a) === n)) {
          exact.push(e);
        }
      }
    }
  }

  // If network specified, sort matching network entries first
  if (network && exact.length > 1) {
    exact.sort((a, b) => {
      const aMatch = a.provider === network || a.network_scope.includes(network) ? 0 : 1;
      const bMatch = b.provider === network || b.network_scope.includes(network) ? 0 : 1;
      return aMatch - bMatch;
    });
  }

  if (exact.length > 0) {
    return { exact, fuzzy: [] };
  }

  // Fuzzy match on natural-language error message / label / description
  const STOPWORDS = new Set([
    'your', 'the', 'was', 'were', 'has', 'have', 'been', 'this', 'that',
    'with', 'from', 'please', 'try', 'again', 'error', 'failed', 'declined',
  ]);
  const rawTokens = n.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const tokens = rawTokens.filter((t) => !STOPWORDS.has(t));
  const queryTokens = tokens.length > 0 ? tokens : rawTokens;
  if (queryTokens.length === 0) {
    return { exact: [], fuzzy: [] };
  }

  const scored: Array<{ entry: ProviderEntry; score: number }> = [];
  for (const e of dataset.allEntries) {
    if (provider && e.provider !== provider) continue;
    const titleWords = new Set(
      `${e.code} ${e.label} ${e.aliases.join(' ')} ${e.primary_canonical_id}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
    );
    const descWords = new Set(
      e.description
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
    );
    let score = 0;
    let matchedCount = 0;
    let titleMatches = 0;
    for (const t of queryTokens) {
      if (titleWords.has(t)) {
        matchedCount += 1;
        titleMatches += 1;
        score += t.length >= 4 ? 4 : 2;
      } else if (descWords.has(t)) {
        matchedCount += 1;
        score += t.length >= 5 ? 2 : 1;
      }
    }
    const coverage = matchedCount / queryTokens.length;
    const isStrongMatch =
      queryTokens.length === 1
        ? titleMatches === 1 && queryTokens[0]!.length >= 4
        : matchedCount >= 2 && coverage >= 0.5 && score >= 4;
    if (isStrongMatch) {
      scored.push({ entry: e, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return { exact: [], fuzzy: scored.slice(0, 5).map((s) => s.entry) };
}
