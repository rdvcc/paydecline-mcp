#!/usr/bin/env tsx
/**
 * Export a compact dataset for the rdvcc.com PayDecline web tool: dist/web-data.json.
 *
 * Shape matches the site's src/lib/paydecline/data.json:
 *   { version, stats, canonical: { [id]: {...} }, entries: [{ p, c, n, sp?, l, d, cid, mc, tf, iso?, vc?, ns?, al?, cw? }], rules }
 * Added (optional, safe to ignore): entries[].vs / vn / src (verification status, note, source URL),
 * entries[].ed (confirmed effective date), canonical[].verification, stats.verification_status_counts,
 * and a top-level `provenance` block describing the export.
 *
 * Reads dist/compiled/index.json, so run `pnpm run build:data` first (the `export:web` script does).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CompiledDataset } from '../src/engine/index-loader.js';

const ROOT = process.cwd();
const indexJson = readFileSync(resolve(ROOT, 'dist/compiled/index.json'), 'utf8');
const ds = JSON.parse(indexJson) as CompiledDataset;
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as { version: string };

const canonical: Record<string, unknown> = {};
for (const [id, r] of Object.entries(ds.canonical)) {
  const rg = r.retry_guidance;
  canonical[id] = {
    canonical_id: r.canonical_id,
    title: r.title,
    domain: r.domain,
    decline_class: r.decline_class,
    severity: r.severity,
    owner: r.owner,
    summary: r.summary,
    retry_guidance: {
      retryable: rg.retryable,
      strategy: rg.strategy,
      min_cooldown_seconds: rg.min_cooldown_seconds,
      max_recommended_attempts: rg.max_recommended_attempts,
      visa_category: rg.network_limits.visa.category,
      visa_penalty_risk: rg.network_limits.visa.penalty_risk,
      visa_notes: rg.network_limits.visa.notes,
      mc_penalty_risk: rg.network_limits.mastercard.penalty_risk,
      mc_notes: rg.network_limits.mastercard.mac_override_guidance,
    },
    developer_actions: r.developer_actions,
    virtual_prepaid_pitfalls: r.virtual_prepaid_pitfalls,
    end_user_message: r.end_user_message,
    reference_urls: r.reference_urls,
    verification: {
      status: r.provenance.verification_status,
      note: r.provenance.verification_note,
      checked_at: r.provenance.checked_at,
      sources: r.provenance.sources.map((s) => s.url),
    },
  };
}

const entries = ds.allEntries.map((e) => {
  const o: Record<string, unknown> = { p: e.provider, c: e.code, n: e.normalized_code };
  if (e.sub_protocol) o.sp = e.sub_protocol;
  o.l = e.label;
  o.d = e.description;
  o.cid = e.primary_canonical_id;
  o.mc = e.mapping_confidence;
  o.tf = e.translation_fidelity;
  if (e.raw_iso_de39_hint) o.iso = e.raw_iso_de39_hint;
  if (e.visa_retry_category !== null && e.visa_retry_category !== undefined) o.vc = e.visa_retry_category;
  if (e.network_scope.length > 0) o.ns = e.network_scope;
  if (e.aliases.length > 0) o.al = e.aliases;
  if (e.collision_warnings.length > 0) o.cw = e.collision_warnings;
  // provenance additions
  if (e.effective_date) o.ed = e.effective_date;
  o.vs = e.provenance.verification_status;
  if (e.provenance.verification_note) o.vn = e.provenance.verification_note;
  o.src = e.provenance.sources[0]?.url;
  return o;
});

const out = {
  version: pkg.version,
  stats: ds.stats,
  provenance: {
    exported_at: new Date().toISOString().slice(0, 10),
    dataset_sha256: createHash('sha256').update(indexJson).digest('hex'),
    note: 'Counts are the entries included in this dataset, not the full official lists. vs = verification status per entry.',
  },
  canonical,
  entries,
  rules: ds.compositeRules,
};

mkdirSync(resolve(ROOT, 'dist'), { recursive: true });
const dest = resolve(ROOT, 'dist/web-data.json');
writeFileSync(dest, JSON.stringify(out));
console.log(
  `[export-web-data] wrote dist/web-data.json (${statSync(dest).size} bytes): ${ds.stats.canonical_count} canonical, ${entries.length} entries, ${ds.compositeRules.length} rules`
);
