import type { z } from 'zod';
import { ExplainDeclineInputSchema } from '../schemas/tools.js';
import type { CanonicalReason } from '../schemas/canonical.js';
import type { ProviderEntry } from '../schemas/provider.js';
import type { CompositeRule } from '../schemas/composite.js';
import { assertNoPanInput } from './pan-guard.js';
import { loadDataset, lookupProviderEntry, normalizeLookupCode } from './index-loader.js';

export type ExplainDeclineInput = z.infer<typeof ExplainDeclineInputSchema>;

const NETWORK_PROVIDERS = new Set(['visa', 'mastercard', 'amex']);
const APPROVAL_CLASSES = new Set(['approved', 'approved_conditional']);
/** Override fields that change the outcome of a decline; never applied when the response code is an approval. */
const OUTCOME_OVERRIDE_KEYS = [
  'canonical_id',
  'decline_class',
  'retryable',
  'retry_strategy',
  'max_recommended_attempts',
  'penalty_risk',
] as const;
const APPROVAL_ADVISORY_STEPS = [
  'The response code is an approval: keep the approval. This rule describes how to handle a declined transaction and does not apply here.',
  'Record the signal with the transaction; it may be relevant to later charges on the same card.',
];
/** Registry region_scope labels mapped to the explain_decline_code region values they cover. */
const REGION_SCOPE_TO_INPUT: Record<string, string[]> = {
  Europe: ['EEA', 'UK'],
  CEMEA: [],
};

function normalizeTwoDigit(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t ? t.padStart(2, '0') : undefined;
}

export interface ExplainDeclineResult {
  matched: boolean;
  match_type: 'exact' | 'fuzzy' | 'unmatched';
  query: ExplainDeclineInput;
  primary_entry: ProviderEntry | null;
  alternative_matches: Array<{
    provider: string;
    code: string;
    label: string;
    canonical_id: string;
  }>;
  canonical: CanonicalReason | null;
  effective_diagnosis: {
    canonical_id: string;
    title: string;
    decline_class: string;
    severity: string;
    owner: string;
    retryable: boolean;
    retry_strategy: string;
    max_recommended_attempts: number;
    penalty_risk: string;
  } | null;
  /** Signals the engine actually used: card network (and where it came from) and the Mastercard MAC. */
  context: {
    network: string | null;
    network_source: 'input_network' | 'input_provider' | 'mastercard_mac' | 'matched_entry' | 'unknown';
    mastercard_mac: string | null;
    mastercard_mac_ignored: boolean;
  };
  /** Plain-language notes about how the inputs were read (ignored signals, region limits, advisory-only rules). */
  notes: string[];
  composite_rules_triggered: Array<{
    rule_id: string;
    title: string;
    /** "applied": the rule changed the diagnosis. "advisory_only": shown for information; the response code is an approval, so the rule's decline handling does not apply. */
    effect: 'applied' | 'advisory_only';
    explanation: string;
    action_steps: string[];
    primary_sources: CompositeRule['primary_sources'];
    source_note?: string;
    reference_url?: string;
  }>;
  collision_warnings: Array<{ network_scope: string; warning: string }>;
  developer_actions: CanonicalReason['developer_actions'];
  virtual_prepaid_pitfalls: CanonicalReason['virtual_prepaid_pitfalls'] | null;
  end_user_message: CanonicalReason['end_user_message'] | null;
  reference_urls: CanonicalReason['reference_urls'];
}

function matchesRule(
  rule: CompositeRule,
  ctx: {
    canonicalId?: string;
    rawCode: string;
    provider?: string;
    network?: string;
    mac?: string;
    avs?: string;
    cvv?: string;
    tdsStatus?: string;
    tdsReason?: string;
    tdsCancel?: string;
    eci?: string;
    cardType?: string;
    region?: string;
    crossBorder?: boolean;
    newCard?: boolean;
    zeroIssuerRecord?: boolean;
    sharedBalancePool?: boolean;
  }
): boolean {
  const w = rule.when;
  if (w.canonical_ids && (!ctx.canonicalId || !w.canonical_ids.includes(ctx.canonicalId))) return false;
  if (w.raw_codes && !w.raw_codes.map((x) => x.toUpperCase()).includes(ctx.rawCode.toUpperCase())) return false;
  if (w.providers && (!ctx.provider || !w.providers.includes(ctx.provider))) return false;
  if (w.networks && (!ctx.network || !w.networks.includes(ctx.network))) return false;
  if (w.mastercard_macs && (!ctx.mac || !w.mastercard_macs.includes(ctx.mac.padStart(2, '0')))) return false;
  if (w.avs_codes && (!ctx.avs || !w.avs_codes.map((x) => x.toUpperCase()).includes(ctx.avs.toUpperCase()))) return false;
  if (w.cvv_codes && (!ctx.cvv || !w.cvv_codes.map((x) => x.toUpperCase()).includes(ctx.cvv.toUpperCase()))) return false;
  if (w.three_ds_status && (!ctx.tdsStatus || !w.three_ds_status.map((x) => x.toUpperCase()).includes(ctx.tdsStatus.toUpperCase()))) return false;
  if (w.three_ds_reason && (!ctx.tdsReason || !w.three_ds_reason.includes(ctx.tdsReason.padStart(2, '0')))) return false;
  if (w.three_ds_cancel && (!ctx.tdsCancel || !w.three_ds_cancel.includes(ctx.tdsCancel.padStart(2, '0')))) return false;
  if (w.eci_values && (!ctx.eci || !w.eci_values.includes(ctx.eci.padStart(2, '0')))) return false;
  if (w.card_types && (!ctx.cardType || !w.card_types.includes(ctx.cardType as never))) return false;
  if (w.regions && (!ctx.region || !w.regions.includes(ctx.region as never))) return false;
  if (w.cross_border !== undefined && ctx.crossBorder !== w.cross_border) return false;
  if (w.new_card !== undefined && ctx.newCard !== w.new_card) return false;
  if (w.zero_issuer_record !== undefined && ctx.zeroIssuerRecord !== w.zero_issuer_record) return false;
  if (w.shared_balance_pool !== undefined && ctx.sharedBalancePool !== w.shared_balance_pool) return false;
  return true;
}

export function explainDecline(rawInput: ExplainDeclineInput): ExplainDeclineResult {
  assertNoPanInput(rawInput, 'explain_decline_code');
  const input = ExplainDeclineInputSchema.parse(rawInput);
  const dataset = loadDataset();

  // Card network as stated by the caller: the network field, or a provider that is itself a card network.
  const explicitNetwork: string | undefined =
    input.network ??
    (input.provider && NETWORK_PROVIDERS.has(input.provider)
      ? input.provider
      : input.provider === 'mastercard_mac'
        ? 'mastercard'
        : undefined);
  const explicitNonMastercard =
    (explicitNetwork !== undefined && explicitNetwork !== 'mastercard') || input.provider === 'discover_jcb_upi';
  const inputMac = normalizeTwoDigit(input.mastercard_mac);
  // MAC is a Mastercard-only field: with no network given, a MAC implies Mastercard; with another network it is ignored.
  const macIgnored = inputMac !== undefined && explicitNonMastercard;
  const lookupNetwork = input.network ?? (inputMac !== undefined && !explicitNonMastercard ? 'mastercard' : undefined);
  const notes: string[] = [];
  if (macIgnored) {
    notes.push(
      `MAC is a Mastercard-only field (Merchant Advice Code); MAC ${inputMac} was ignored because the card network is ${explicitNetwork ?? 'discover/jcb/unionpay'}.`
    );
  }

  const { exact, fuzzy } = lookupProviderEntry(dataset, input.code, input.provider, lookupNetwork);
  const candidates = exact.length > 0 ? exact : fuzzy;
  const primary = candidates[0] ?? null;

  if (!primary) {
    return {
      matched: false,
      match_type: 'unmatched',
      query: input,
      primary_entry: null,
      alternative_matches: [],
      canonical: null,
      effective_diagnosis: null,
      context: {
        network: explicitNetwork ?? lookupNetwork ?? null,
        network_source: input.network ? 'input_network' : explicitNetwork ? 'input_provider' : lookupNetwork ? 'mastercard_mac' : 'unknown',
        mastercard_mac: macIgnored ? null : (inputMac ?? null),
        mastercard_mac_ignored: macIgnored,
      },
      notes,
      composite_rules_triggered: [],
      collision_warnings: [],
      developer_actions: [],
      virtual_prepaid_pitfalls: null,
      end_user_message: null,
      reference_urls: [
        { title: 'PayDecline Interactive Diagnostics Tool', url: 'https://rdvcc.com/en/tools/paydecline', kind: 'guide' },
        { title: 'Payment Declined Troubleshooting Guide', url: 'https://rdvcc.com/en/guides/payment-failed', kind: 'guide' },
      ],
    };
  }

  let canonical = dataset.canonical[primary.primary_canonical_id] ?? null;
  if (!canonical) {
    throw new Error(`Broken canonical reference: ${primary.primary_canonical_id}`);
  }

  // Extract implicit sub-signals if the primary lookup itself was MAC / AVS / 3DS2
  const inferredMac = macIgnored
    ? undefined
    : (inputMac ?? (primary.provider === 'mastercard_mac' ? primary.code : undefined));

  let network: string | undefined;
  let networkSource: ExplainDeclineResult['context']['network_source'];
  if (input.network) {
    network = input.network;
    networkSource = 'input_network';
  } else if (explicitNetwork) {
    network = explicitNetwork;
    networkSource = 'input_provider';
  } else if (inferredMac !== undefined) {
    network = 'mastercard';
    networkSource = 'mastercard_mac';
  } else if (NETWORK_PROVIDERS.has(primary.provider)) {
    network = primary.provider;
    networkSource = 'matched_entry';
  } else if (primary.provider === 'mastercard_mac') {
    network = 'mastercard';
    networkSource = 'matched_entry';
  } else {
    network = undefined;
    networkSource = 'unknown';
  }

  // Region-limited codes (e.g. Visa 1A / 70: Europe and CEMEA only).
  if (input.region && input.region !== 'GLOBAL' && primary.region_scope.length > 0) {
    const covered = primary.region_scope.flatMap((r) => REGION_SCOPE_TO_INPUT[r] ?? []);
    if (!covered.includes(input.region)) {
      const scope = primary.region_scope.join(' and ');
      const where = primary.provider === 'visa' ? 'Visa Core Rules Table 7-2 lists' : 'This registry lists';
      notes.push(
        `${where} code ${primary.code} for the ${scope} region${primary.region_scope.length > 1 ? 's' : ''} only; region ${input.region} is outside ${primary.region_scope.length > 1 ? 'them' : 'it'}. Confirm with your acquirer or processor what the code means for this transaction before acting on the "${primary.label}" reading.`
      );
    }
  }
  const inferredAvs = input.avs_code ?? (primary.provider === 'avs' ? primary.code : undefined);
  const inferredCvv = input.cvv_code ?? (primary.provider === 'cvv2' ? primary.code : undefined);
  const inferredTdsReason =
    input.three_ds_reason ??
    (primary.provider === 'emv_3ds2' && primary.sub_protocol === 'transStatusReason'
      ? primary.code.replace('reason:', '')
      : undefined);
  const inferredTdsCancel =
    input.three_ds_cancel ??
    (primary.provider === 'emv_3ds2' && primary.sub_protocol === 'challengeCancel'
      ? primary.code.replace('cancel:', '')
      : undefined);
  const inferredEci =
    input.eci ??
    (primary.provider === 'emv_3ds2' && primary.sub_protocol === 'eci'
      ? primary.code.split(':').pop()
      : undefined);

  const ruleCtx = {
    canonicalId: canonical.canonical_id,
    rawCode: primary.code,
    provider: primary.provider,
    network,
    mac: inferredMac,
    avs: inferredAvs,
    cvv: inferredCvv,
    tdsStatus: input.three_ds_status,
    tdsReason: inferredTdsReason,
    tdsCancel: inferredTdsCancel,
    eci: inferredEci,
    cardType: input.card_type,
    region: input.region,
    crossBorder: input.cross_border,
    newCard: input.new_card,
    zeroIssuerRecord: input.zero_issuer_record,
    sharedBalancePool: input.shared_balance_pool,
  };

  const triggered = dataset.compositeRules
    .filter((r) => matchesRule(r, ruleCtx))
    .sort((a, b) => b.priority - a.priority);

  // Start from canonical baseline and apply highest-priority composite overrides cleanly
  const effective = {
    canonical_id: canonical.canonical_id,
    title: canonical.title,
    decline_class: canonical.decline_class as string,
    severity: canonical.severity as string,
    owner: canonical.owner as string,
    retryable: canonical.retry_guidance.retryable,
    retry_strategy: canonical.retry_guidance.strategy as string,
    max_recommended_attempts: canonical.retry_guidance.max_recommended_attempts,
    penalty_risk:
      network === 'mastercard'
        ? canonical.retry_guidance.network_limits.mastercard.penalty_risk
        : network === 'visa'
          ? canonical.retry_guidance.network_limits.visa.penalty_risk
          : canonical.retry_guidance.network_limits.visa.penalty_risk === 'immediate' ||
              canonical.retry_guidance.network_limits.mastercard.penalty_risk === 'immediate'
            ? 'immediate'
            : canonical.retry_guidance.network_limits.visa.penalty_risk,
  };

  // An approval stays an approval: rules may add information, but never change the outcome.
  const baselineIsApproval = APPROVAL_CLASSES.has(canonical.decline_class);
  const advisoryOnly = new Set<string>();

  // Apply from lowest priority to highest priority so highest priority wins
  for (const r of [...triggered].reverse()) {
    if (baselineIsApproval && OUTCOME_OVERRIDE_KEYS.some((k) => r.overrides[k] !== undefined)) {
      advisoryOnly.add(r.rule_id);
      continue;
    }
    if (r.overrides.canonical_id && dataset.canonical[r.overrides.canonical_id]) {
      canonical = dataset.canonical[r.overrides.canonical_id]!;
      effective.canonical_id = canonical.canonical_id;
      effective.title = canonical.title;
    }
    if (r.overrides.decline_class !== undefined) effective.decline_class = r.overrides.decline_class;
    if (r.overrides.severity !== undefined) effective.severity = r.overrides.severity;
    if (r.overrides.owner !== undefined) effective.owner = r.overrides.owner;
    if (r.overrides.retryable !== undefined) effective.retryable = r.overrides.retryable;
    if (r.overrides.retry_strategy !== undefined) effective.retry_strategy = r.overrides.retry_strategy;
    if (r.overrides.max_recommended_attempts !== undefined) effective.max_recommended_attempts = r.overrides.max_recommended_attempts;
    if (r.overrides.penalty_risk !== undefined) effective.penalty_risk = r.overrides.penalty_risk;
  }

  // Gather collision warnings from primary entry and matched sub-signal entries
  const warnings = [...primary.collision_warnings];
  if (inferredAvs && primary.provider !== 'avs') {
    const avsHit = dataset.forwardIndex['avs']?.[normalizeLookupCode(inferredAvs)];
    if (avsHit) warnings.push(...avsHit.collision_warnings);
  }
  if (inferredTdsReason && primary.provider !== 'emv_3ds2') {
    const tHit = dataset.forwardIndex['emv_3ds2']?.[normalizeLookupCode(`reason:${inferredTdsReason}`)];
    if (tHit) warnings.push(...tHit.collision_warnings);
  }

  if (advisoryOnly.size > 0) {
    notes.push(
      `The response code is an approval (${effective.canonical_id}). Rule(s) ${[...advisoryOnly].join(', ')} describe handling for declined transactions and are shown as advisory only: the approval stands, and no retry or new payment method is needed for this transaction.`
    );
  }

  const refs = [...canonical.reference_urls];
  for (const r of triggered) {
    if (r.reference_url && !refs.some((x) => x.url === r.reference_url)) {
      refs.push({ title: r.title, url: r.reference_url, kind: 'guide' });
    }
  }

  return {
    matched: true,
    match_type: exact.length > 0 ? 'exact' : 'fuzzy',
    query: input,
    primary_entry: primary,
    alternative_matches: candidates.slice(1, 6).map((c) => ({
      provider: c.provider,
      code: c.code,
      label: c.label,
      canonical_id: c.primary_canonical_id,
    })),
    canonical,
    effective_diagnosis: effective,
    context: {
      network: network ?? null,
      network_source: networkSource,
      mastercard_mac: inferredMac ?? null,
      mastercard_mac_ignored: macIgnored,
    },
    notes,
    composite_rules_triggered: triggered.map((r) => {
      const advisory = advisoryOnly.has(r.rule_id);
      return {
        rule_id: r.rule_id,
        title: r.title,
        effect: advisory ? ('advisory_only' as const) : ('applied' as const),
        explanation: r.explanation,
        action_steps: advisory ? APPROVAL_ADVISORY_STEPS : r.action_steps,
        primary_sources: r.primary_sources,
        ...(r.source_note ? { source_note: r.source_note } : {}),
        reference_url: r.reference_url,
      };
    }),
    collision_warnings: warnings,
    developer_actions: canonical.developer_actions,
    virtual_prepaid_pitfalls: canonical.virtual_prepaid_pitfalls,
    end_user_message: canonical.end_user_message,
    reference_urls: refs,
  };
}
