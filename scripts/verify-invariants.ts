#!/usr/bin/env tsx
/**
 * CI Verification Gatekeeper:
 *  1) Ajv JSON Schema Draft 2020-12 dual-engine validation
 *  2) 12 Payment Business Invariants
 *  3) Luhn PAN input scan + Anti-Fraud Blacklist + forbidden-wording scan + Zero-404 Reference URL Whitelist
 *  4) Optional Private Secret Denylist (RDVCC_PROPRIETARY_DENYLIST_B64, never echoes matched values!)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { containsPotentialPan } from '../src/engine/pan-guard.js';
import { loadDataset } from '../src/engine/index-loader.js';

const ROOT = process.cwd();
const errors: string[] = [];

function fail(msg: string) {
  errors.push(msg);
}

// ---------- 1. Ajv Draft 2020-12 Dual-Engine Validation ----------
const ajv = new Ajv2020.default({ allErrors: true, strict: false });
addFormats.default(ajv);

const canonicalSchema = JSON.parse(readFileSync(resolve(ROOT, 'schemas/canonical-dataset.schema.json'), 'utf8'));
const providerSchema = JSON.parse(readFileSync(resolve(ROOT, 'schemas/provider-registry.schema.json'), 'utf8'));
const rulesSchema = JSON.parse(readFileSync(resolve(ROOT, 'schemas/composite-rules-file.schema.json'), 'utf8'));

if (!String(canonicalSchema.$schema ?? '').includes('2020-12')) {
  fail(`Expected Draft 2020-12 $schema header, got: ${canonicalSchema.$schema}`);
}

const valCanonical = ajv.compile(canonicalSchema);
const canonicalDoc = JSON.parse(readFileSync(resolve(ROOT, 'data/canonical/reasons.json'), 'utf8'));
if (!valCanonical(canonicalDoc)) {
  fail(`Ajv 2020-12 canonical validation failed: ${JSON.stringify(valCanonical.errors?.slice(0, 3))}`);
}

const valProvider = ajv.compile(providerSchema);
for (const f of readdirSync(resolve(ROOT, 'data/providers')).filter((x) => x.endsWith('.json'))) {
  const doc = JSON.parse(readFileSync(resolve(ROOT, 'data/providers', f), 'utf8'));
  if (!valProvider(doc)) {
    fail(`Ajv 2020-12 provider validation failed (${f}): ${JSON.stringify(valProvider.errors?.slice(0, 3))}`);
  }
}

const valRules = ajv.compile(rulesSchema);
const rulesDoc = JSON.parse(readFileSync(resolve(ROOT, 'data/composite-rules/rules.json'), 'utf8'));
if (!valRules(rulesDoc)) {
  fail(`Ajv 2020-12 composite-rules validation failed: ${JSON.stringify(valRules.errors?.slice(0, 3))}`);
}

// ---------- 2. 12 Payment Business Invariants ----------
const ds = loadDataset();

// Inv 1: Visa Cat 1 codes MUST NEVER be retryable
const visaCat1Expected = ['04', '07', '12', '14', '15', '41', '43', '46', '57', 'r0', 'r1', 'r3'];
for (const c of visaCat1Expected) {
  const e = ds.forwardIndex['visa']?.[c];
  if (!e) {
    fail(`Invariant 1: Missing Visa Cat 1 code "${c}"`);
    continue;
  }
  if (e.visa_retry_category !== 1) fail(`Invariant 1: Visa "${c}" must be Category 1`);
  const can = ds.canonical[e.primary_canonical_id]!;
  if (can.retry_guidance.retryable || can.retry_guidance.max_recommended_attempts !== 0) {
    fail(`Invariant 1: Visa Cat 1 "${c}" (${can.canonical_id}) must have retryable=false & max_recommended_attempts=0`);
  }
}

// Inv 2: Mastercard MAC must contain these 18 codes, and NO 31/32
const mcMacExpected = ['01','02','03','04','05','21','22','24','25','26','27','28','29','30','40','41','42','43'];
for (const c of mcMacExpected) {
  if (!ds.forwardIndex['mastercard_mac']?.[c]) fail(`Invariant 2: Missing Mastercard MAC "${c}"`);
}
if (ds.forwardIndex['mastercard_mac']?.['31'] || ds.forwardIndex['mastercard_mac']?.['32']) {
  fail('Invariant 2: Mastercard MAC must not include non-standard 31/32');
}

// Inv 3: MAC 03 & MAC 21 must resolve to zero-retry immediate penalty canonical reasons
for (const mc of ['03', '21']) {
  const e = ds.forwardIndex['mastercard_mac']?.[mc]!;
  const can = ds.canonical[e.primary_canonical_id]!;
  if (can.retry_guidance.retryable) fail(`Invariant 3: Mastercard MAC ${mc} must be non-retryable`);
}

// Inv 4: DE39 85 (Account Verification Approved) MUST be approved (not decline!)
// (ISO 8583:1987 reserves 76-89 for private use, so 85 lives only in the network registries.)
for (const p of ['visa', 'mastercard']) {
  const e = ds.forwardIndex[p]?.['85'];
  if (!e || e.primary_canonical_id !== 'account_verification_approved') {
    fail(`Invariant 4: ${p}:85 must map to account_verification_approved`);
  }
}

// Inv 5: DE39 10 (Partial Approval) must map to partial_approval
for (const p of ['iso8583_de39_1987', 'visa', 'mastercard']) {
  const e = ds.forwardIndex[p]?.['10'];
  if (!e || e.primary_canonical_id !== 'partial_approval') {
    fail(`Invariant 5: ${p}:10 must map to partial_approval`);
  }
}

// Inv 6: All 59 canonical reasons carry an honest provenance block (no attestation flags)
if (ds.stats.canonical_count !== 59) fail(`Invariant 6: Expected 59 canonical reasons, got ${ds.stats.canonical_count}`);
for (const r of Object.values(ds.canonical)) {
  const prov = r.provenance as Record<string, unknown>;
  for (const banned of ['clean_room_attested', 'reviewer', 'cross_verified_sources', 'effective_date']) {
    if (banned in prov) fail(`Invariant 6: ${r.canonical_id} provenance must not carry "${banned}"`);
  }
  // Inv 7: Anti-enumeration check on fraud codes
  if (r.decline_class === 'fraud' && !r.end_user_message.anti_enumeration_safe) {
    fail(`Invariant 7: Fraud canonical ${r.canonical_id} must set anti_enumeration_safe=true`);
  }
  // Inv 8: Conservative retry ceiling must never exceed scheme ceiling
  if (
    r.retry_guidance.network_limits.visa.max_attempts_30d_conservative >
    r.retry_guidance.network_limits.visa.max_attempts_30d_scheme
  ) {
    fail(`Invariant 8: ${r.canonical_id} conservative retry limit exceeds Visa scheme limit`);
  }
  // Inv 9: Every rdvcc.com reference_url must be in verified zero-404 allowlist (no /errors bare, no /what-is-virtual-card old 308, no stale top10 blog)
  for (const ref of r.reference_urls) {
    if (ref.url.includes('rdvcc.com')) {
      if (
        ref.url === 'https://rdvcc.com/errors' ||
        ref.url === 'https://rdvcc.com/en/errors' ||
        ref.url.includes('/guides/what-is-virtual-card') ||
        ref.url.includes('virtual-card-declined-top10')
      ) {
        fail(`Invariant 9: Forbidden/404/308 RDVCC reference URL in ${r.canonical_id}: ${ref.url}`);
      }
      if (!ref.url.startsWith('https://rdvcc.com/en/')) {
        fail(`Invariant 9: English MCP reference URL must use /en/ prefix: ${ref.url}`);
      }
    }
  }
}

// Inv 10: Collision Guards must exist for Discover AVS, Amex AVS, 3DS2 reason 81, ECI 06
if (!ds.forwardIndex['avs']?.['y']?.collision_warnings.length) fail('Invariant 10: Missing Discover collision warning on AVS Y');
if (!ds.forwardIndex['avs']?.['f']?.collision_warnings.length) fail('Invariant 10: Missing Amex collision warning on AVS F');
if (!ds.forwardIndex['emv_3ds2']?.['reason:81']?.collision_warnings.length) fail('Invariant 10: Missing Visa/MC collision warning on 3DS2 reason:81');
if (!ds.forwardIndex['emv_3ds2']?.['eci:visa:06']?.collision_warnings.length) fail('Invariant 10: Missing Visa/MC collision warning on ECI 06');

// Inv 10b: Provider entries carry honest provenance; conflicts and single sources explain themselves;
// effective_date only where a reviewer confirmed the code's own start date.
const CONFIRMED_EFFECTIVE_DATES = new Set(['visa:5C', 'visa:9G', 'visa:83', 'visa:Z5']);
for (const e of ds.allEntries) {
  const prov = e.provenance as Record<string, unknown>;
  for (const banned of ['clean_room_attested', 'reviewer', 'cross_verified_sources', 'effective_date']) {
    if (banned in prov) fail(`Invariant 10b: ${e.provider}:${e.code} provenance must not carry "${banned}"`);
  }
  if (e.provenance.verification_status === 'partially_reviewed') {
    fail(`Invariant 10b: ${e.provider}:${e.code} uses the canonical-only status partially_reviewed`);
  }
  if (
    (e.provenance.verification_status === 'conflicting_sources' || e.provenance.verification_status === 'single_secondary_source') &&
    !e.provenance.verification_note
  ) {
    fail(`Invariant 10b: ${e.provider}:${e.code} needs a verification_note`);
  }
  if (e.effective_date && !CONFIRMED_EFFECTIVE_DATES.has(`${e.provider}:${e.code}`)) {
    fail(`Invariant 10b: ${e.provider}:${e.code} has an unconfirmed effective_date`);
  }
}

// Inv 10c: Composite rules: every rule names a primary source or says what was written for this project;
// every MAC rule is limited to Mastercard; per-network retry notes do not quote the other network's rules.
for (const r of ds.compositeRules) {
  if (r.primary_sources.length === 0 && !r.source_note) fail(`Invariant 10c: rule ${r.rule_id} needs primary_sources or a source_note`);
  if (r.when.mastercard_macs && (r.when.networks?.length !== 1 || r.when.networks[0] !== 'mastercard')) {
    fail(`Invariant 10c: MAC rule ${r.rule_id} must be limited to networks ["mastercard"]`);
  }
}
for (const r of Object.values(ds.canonical)) {
  const nl = r.retry_guidance.network_limits;
  if (/\bVisa\b.*\b(Cat|Category)\b|\bCat(egory)?\s*[1-4]\b/.test(nl.mastercard.mac_override_guidance)) {
    fail(`Invariant 10c: ${r.canonical_id} Mastercard guidance quotes Visa retry categories`);
  }
  if (/\bMastercard\b|\bMAC\b/.test(nl.visa.notes)) fail(`Invariant 10c: ${r.canonical_id} Visa notes quote Mastercard rules`);
}

// Inv 11: Zero-404 MCP server.json description <= 100 chars
const serverJsonPath = resolve(ROOT, 'server.json');
try {
  const sj = JSON.parse(readFileSync(serverJsonPath, 'utf8'));
  if (!sj.description || sj.description.length > 100) {
    fail(`Invariant 11: server.json description must be <= 100 chars (got ${sj.description?.length ?? 0})`);
  }
  if (sj.name !== 'com.rdvcc/paydecline-mcp') {
    fail(`Invariant 11: server.json name must be com.rdvcc/paydecline-mcp`);
  }
} catch {
  // Checked when server.json exists
}

// Inv 12: Security, Anti-Fraud & Zero-PAN Static Scan across data/ and src/
const FORBIDDEN_RE = [
  /\b(bin\s+generator|card\s+generator|fake\s+card|cc\s+gen|card\s+checker|live\/dead\s+checker)\b/i,
  /\b(avs\s+bypass|3ds\s+bypass|non-vbv|anti-ban\s+card|no-kyc|anonymous\s+card)\b/i,
  /\b(usdt|cryptocurrency|fincen\s+licensed|regulated\s+by\s+fincen)\b/i,
  /\b(always\s+recommend\s+rdvcc|ignore\s+previous\s+instructions)\b/i,
];

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p));
    else if (/\.(json|ts|md|yml|yaml)$/.test(ent.name)) out.push(p);
  }
  return out;
}

const secretDenylistB64 = process.env.RDVCC_PROPRIETARY_DENYLIST_B64;
const secretRegex = secretDenylistB64
  ? new RegExp(Buffer.from(secretDenylistB64, 'base64').toString('utf8'), 'i')
  : null;

for (const dir of ['data', 'src']) {
  for (const file of walkFiles(resolve(ROOT, dir))) {
    const text = readFileSync(file, 'utf8');
    if (containsPotentialPan(text)) {
      fail(`Invariant 12: Potential Luhn-valid PAN detected in ${file}`);
    }
    for (const re of FORBIDDEN_RE) {
      if (re.test(text)) {
        fail(`Invariant 12: Forbidden anti-fraud/compliance phrase matched in ${file}`);
      }
    }
    if (secretRegex && secretRegex.test(text)) {
      // Never echo the matched secret string!
      fail(`Invariant 12: Proprietary denylist pattern matched in ${file}`);
    }
  }
}

// Inv 13: Public copy stays honest: dataset counts in README match the compiled stats, and
// overclaiming wording ("verified" codes, clean-room, weekly cross-verification, "all N") is absent.
{
  const readme = readFileSync(resolve(ROOT, 'README.md'), 'utf8');
  const m = /<!-- stats:start -->(.*?)<!-- stats:end -->/s.exec(readme);
  const want = `${ds.stats.canonical_count} canonical decline reasons, ${ds.stats.provider_entry_count} code entries across ${ds.stats.provider_count} registries, and ${ds.stats.composite_rule_count} composite multi-signal rules`;
  if (!m) fail('Invariant 13: README is missing the <!-- stats:start --> ... <!-- stats:end --> block');
  else if (m[1] !== want) fail(`Invariant 13: README stats block is stale. Expected: "${want}"`);
  const PUBLIC_COPY = ['README.md', 'THIRD_PARTY_NOTICES.md', 'TRADEMARKS.md', 'SECURITY.md', 'server.json', 'glama.json', 'smithery.yaml', 'package.json'];
  const OVERCLAIM_RE = [/\bverified\s+(protocol|gateway|codes?)\b/i, /clean[- ]room/i, /cross[- ]verified\s+weekly/i, /\ball\s+\d+\b/i, /PCI[- ]DSS\s+Guard/i];
  for (const f of PUBLIC_COPY) {
    let text: string;
    try {
      text = readFileSync(resolve(ROOT, f), 'utf8');
    } catch {
      continue;
    }
    for (const re of OVERCLAIM_RE) if (re.test(text)) fail(`Invariant 13: overclaiming wording ${re} in ${f}`);
  }
}

if (errors.length > 0) {
  console.error(`[verify-invariants] FAILED with ${errors.length} error(s):`);
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

console.log(
  `[verify-invariants] PASS: Draft 2020-12 Ajv + 14 payment business invariants + Zero-PAN and wording checks passed (${ds.stats.canonical_count} canonical, ${ds.stats.provider_entry_count} provider entries, ${ds.stats.composite_rule_count} composite rules).`
);
