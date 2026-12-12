import type { z } from 'zod';
import { CheckRetryPolicyInputSchema } from '../schemas/tools.js';
import { assertNoPanInput } from './pan-guard.js';
import { explainDecline, type ExplainDeclineResult } from './explain.js';

export type CheckRetryPolicyInput = z.input<typeof CheckRetryPolicyInputSchema>;

export type RetryDecisionCode =
  | 'STOP_FEE_RISK'
  | 'STOP_NOT_RECOMMENDED'
  | 'STOP_LIMIT_REACHED'
  | 'STEP_UP_SCA_REQUIRED'
  | 'FIX_DATA_BEFORE_RETRY'
  | 'RETRY_AFTER_COOLDOWN'
  | 'NO_RETRY_NEEDED_APPROVED';

/** Retry guidance for one card network. Visa and Mastercard are evaluated separately and never merged. */
export interface NetworkRetryDecision {
  network: string;
  allowed_to_retry: boolean;
  decision_code: RetryDecisionCode;
  /** Hours to wait before the next attempt; null when the wait depends on data the tool does not have. */
  min_wait_hours: number | null;
  /** null when this network has no such counter in this tool (e.g. Visa has no 24-hour limit). */
  remaining_safe_attempts_30d: number | null;
  remaining_safe_attempts_24h: number | null;
  fee_exposure: string;
  rule_summary: string;
  reasons: string[];
  recommended_next_step: string;
}

export interface RetryPolicyDecision {
  /** True only if every network in by_network allows a retry. */
  allowed_to_retry: boolean;
  /** The shared decision when all networks agree; DEPENDS_ON_NETWORK when the network is unknown and they differ. */
  decision_code: RetryDecisionCode | 'DEPENDS_ON_NETWORK';
  canonical_id: string | null;
  /** Network the answer applies to; null when no network was given or implied (both Visa and Mastercard are shown). */
  network: string | null;
  transaction_type: 'CIT' | 'MIT' | 'unknown';
  by_network: Record<string, NetworkRetryDecision>;
  notes: string[];
  recommended_next_step: string;
}

const MC_TIMED_MAC_HOURS: Record<string, number> = {
  '24': 1,
  '25': 24,
  '26': 48,
  '27': 96,
  '28': 144,
  '29': 192,
  '30': 240,
};

// Limits: Visa Core Rules Table 7-2 (20 reattempts in 30 days for Categories 2-4) with this tool's conservative 15;
// Mastercard excess-attempt thresholds (10 in 24 hours / 35 in 30 days) and all fee figures: PayPal
// "Avoid excessive retries penalties" fee table (acquirer pass-through may differ).
const VISA_CONSERVATIVE_30D = 15;
const MC_24H = 10;
const MC_30D = 35;
const MC_TPE_FEE = 'Mastercard excess-attempt fees (US $0.50 / EU €0.55 per attempt) apply beyond 10 declined attempts in 24 hours or 35 in 30 days.';

type Ctx = {
  diag: ExplainDeclineResult;
  input: z.infer<typeof CheckRetryPolicyInputSchema>;
};

function stepUpNextStep(t: 'CIT' | 'MIT' | 'unknown'): string {
  if (t === 'CIT') return 'Launch an interactive EMV 3DS2 challenge now and resubmit with the authentication cryptogram/ECI.';
  if (t === 'MIT') return 'Send the customer a payment link to complete an interactive EMV 3DS2 challenge.';
  return 'If the customer is in session (CIT): launch an EMV 3DS2 challenge now and resubmit with the authentication result. If merchant-initiated (MIT): send the customer a link to authenticate the payment. Pass transaction_type for a single answer.';
}

function visaCategory({ diag }: Ctx): 1 | 2 | 3 | 4 | null {
  // The response code's own Visa Table 7-2 category wins over the canonical reason's category
  // (e.g. 5C and N3 are Cat 2 even though their canonical reason is usually Cat 1).
  const codeCat = diag.primary_entry?.visa_retry_category;
  if (codeCat !== undefined && codeCat !== null) return codeCat;
  return diag.canonical!.retry_guidance.network_limits.visa.category;
}

function evaluateVisa(ctx: Ctx): NetworkRetryDecision {
  const { diag, input } = ctx;
  const eff = diag.effective_diagnosis!;
  const rg = diag.canonical!.retry_guidance;
  const cat = visaCategory(ctx);
  const fee = input.cross_border ? '$0.25 cross-border' : '$0.10 domestic';
  const base = { network: 'visa', rule_summary: rg.network_limits.visa.notes };
  const cit =
    input.transaction_type === 'unknown'
      ? 'Visa counts CIT and MIT reattempts separately; attempts_last_30d is read as the count for this transaction type.'
      : `Visa counts ${input.transaction_type} reattempts separately from the other type.`;

  if (cat === 1) {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'STOP_FEE_RISK',
      min_wait_hours: null,
      remaining_safe_attempts_30d: 0,
      remaining_safe_attempts_24h: null,
      fee_exposure: `Visa Category 1 reattempt fee: ${fee} per reattempt.`,
      reasons: ['Visa Table 7-2 Category 1 (issuer will never approve): never resubmit for the same payment credential.'],
      recommended_next_step: 'Remove the card from automated retries and ask the customer for another payment method.',
    };
  }

  if (eff.retry_strategy === 'never') {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'STOP_NOT_RECOMMENDED',
      min_wait_hours: null,
      remaining_safe_attempts_30d: null,
      remaining_safe_attempts_24h: null,
      fee_exposure: `Not a Visa Category 1 code: Visa permits up to 20 reattempts in 30 days and charges ${fee} per reattempt beyond that.`,
      reasons: [
        `${cat ? `Visa Table 7-2 Category ${cat}: reattempts are permitted, but ` : ''}"${eff.canonical_id}" is not expected to succeed without a change; this tool recommends not retrying automatically.`,
      ],
      recommended_next_step: 'Do not retry automatically; ask the customer to contact their card issuer or use another payment method.',
    };
  }

  const rem30 = Math.max(0, VISA_CONSERVATIVE_30D - input.attempts_last_30d);

  if (eff.retry_strategy === 'after_sca_challenge') {
    return {
      ...base,
      allowed_to_retry: true,
      decision_code: 'STEP_UP_SCA_REQUIRED',
      min_wait_hours: 0,
      remaining_safe_attempts_30d: rem30,
      remaining_safe_attempts_24h: null,
      fee_exposure: 'Low if the retry carries 3DS authentication; a blind retry without 3DS is likely to be declined again.',
      reasons: ['Authentication required: do not blind-retry the authorization; complete EMV 3DS2 first.', cit],
      recommended_next_step: stepUpNextStep(input.transaction_type),
    };
  }

  if (eff.retry_strategy === 'after_data_fix' || eff.retry_strategy === 'account_updater_first') {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'FIX_DATA_BEFORE_RETRY',
      min_wait_hours: null,
      remaining_safe_attempts_30d: rem30,
      remaining_safe_attempts_24h: null,
      fee_exposure: `Retrying unchanged data repeats the decline and uses up Visa's 20-in-30-days allowance (${fee} per reattempt beyond it).`,
      reasons: [
        eff.retry_strategy === 'account_updater_first'
          ? 'Fetch updated credentials via Visa Account Updater before retrying.'
          : 'Resubmitting identical card/address/CVV data will repeat the decline.',
      ],
      recommended_next_step: 'Correct the card/AVS/CVV data or run Account Updater before a single fresh attempt.',
    };
  }

  if (rem30 <= 0) {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'STOP_LIMIT_REACHED',
      min_wait_hours: null,
      remaining_safe_attempts_30d: 0,
      remaining_safe_attempts_24h: null,
      fee_exposure: `Visa charges ${fee} per reattempt beyond 20 in 30 days.`,
      reasons: [
        `30-day attempt count (${input.attempts_last_30d}) reached this tool's conservative Visa limit of ${VISA_CONSERVATIVE_30D} (Visa Table 7-2 allows 20 in 30 days).`,
        cit,
      ],
      recommended_next_step:
        'Pause automated retries. Resume only after earlier attempts fall outside the rolling 30-day window; how long that takes depends on when those attempts were made.',
    };
  }

  const waitHours = diag.canonical!.retry_guidance.min_cooldown_seconds !== null
    ? Math.max(1, Math.round(diag.canonical!.retry_guidance.min_cooldown_seconds / 3600))
    : 24;
  return {
    ...base,
    allowed_to_retry: true,
    decision_code: 'RETRY_AFTER_COOLDOWN',
    min_wait_hours: waitHours,
    remaining_safe_attempts_30d: rem30,
    remaining_safe_attempts_24h: null,
    fee_exposure: `None while staying within 20 reattempts in 30 days (${fee} per reattempt beyond that).`,
    reasons: [
      `Soft decline: ${input.attempts_last_30d}/${VISA_CONSERVATIVE_30D} attempts in 30 days against this tool's conservative Visa limit (Visa Table 7-2 allows 20).`,
      cit,
    ],
    recommended_next_step: `Schedule the next retry no earlier than +${waitHours}h; do not change the acquiring identifier, acquirer/merchant country, MCC, POS condition code, POS environment, POS entry mode or ECI between reattempts (Visa Core Rules §1.7.2.1).`,
  };
}

function evaluateMastercard(ctx: Ctx): NetworkRetryDecision {
  const { diag, input } = ctx;
  const eff = diag.effective_diagnosis!;
  const rg = diag.canonical!.retry_guidance;
  const mac = diag.context.mastercard_mac ?? undefined;
  const base = { network: 'mastercard', rule_summary: rg.network_limits.mastercard.mac_override_guidance };

  if (mac === '03' || mac === '21') {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'STOP_FEE_RISK',
      min_wait_hours: null,
      remaining_safe_attempts_30d: 0,
      remaining_safe_attempts_24h: 0,
      fee_exposure:
        'If a retry within 30 days is declined again with MAC 03 or 21, Mastercard charges US $0.03 / EU €0.50 per declined attempt (PayPal fee table; acquirer pass-through may differ).',
      reasons: [
        `Mastercard MAC ${mac} (${mac === '03' ? 'Do not try again' : 'Payment cancellation'}): do not retry this transaction for at least 30 days.`,
      ],
      recommended_next_step:
        mac === '21'
          ? 'Stop the recurring schedule on this card; resume only after the customer gives fresh consent in a new customer-initiated payment.'
          : 'Remove the card from automated retries and ask the customer for another payment method.',
    };
  }

  if (eff.retry_strategy === 'never') {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'STOP_NOT_RECOMMENDED',
      min_wait_hours: null,
      remaining_safe_attempts_30d: null,
      remaining_safe_attempts_24h: null,
      fee_exposure: `No Mastercard fee specific to this code. ${MC_TPE_FEE}`,
      reasons: [`"${eff.canonical_id}" is not expected to succeed on retry; this tool recommends not retrying automatically.`],
      recommended_next_step: 'Do not retry automatically; ask the customer to contact their card issuer or use another payment method.',
    };
  }

  const rem30 = Math.max(0, MC_30D - input.attempts_last_30d);
  const rem24 = Math.max(0, MC_24H - input.attempts_last_24h);

  if (eff.retry_strategy === 'after_sca_challenge') {
    return {
      ...base,
      allowed_to_retry: true,
      decision_code: 'STEP_UP_SCA_REQUIRED',
      min_wait_hours: 0,
      remaining_safe_attempts_30d: rem30,
      remaining_safe_attempts_24h: rem24,
      fee_exposure: `Low if the retry carries 3DS authentication; a blind retry is likely to be declined again. ${MC_TPE_FEE}`,
      reasons: ['Authentication required: do not blind-retry the authorization; complete EMV 3DS2 first.'],
      recommended_next_step: stepUpNextStep(input.transaction_type),
    };
  }

  if (eff.retry_strategy === 'after_data_fix' || eff.retry_strategy === 'account_updater_first') {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'FIX_DATA_BEFORE_RETRY',
      min_wait_hours: null,
      remaining_safe_attempts_30d: rem30,
      remaining_safe_attempts_24h: rem24,
      fee_exposure: `Retrying unchanged data repeats the decline and counts toward the excess-attempt thresholds. ${MC_TPE_FEE}`,
      reasons: [
        eff.retry_strategy === 'account_updater_first'
          ? 'Fetch updated credentials via Mastercard Automatic Billing Updater before retrying.'
          : 'Resubmitting identical card/address/CVC data will repeat the decline.',
      ],
      recommended_next_step: 'Correct the card/AVS/CVC data or run the account updater before a single fresh attempt.',
    };
  }

  if (rem30 <= 0 || rem24 <= 0) {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'STOP_LIMIT_REACHED',
      min_wait_hours: null,
      remaining_safe_attempts_30d: 0,
      remaining_safe_attempts_24h: 0,
      fee_exposure: MC_TPE_FEE,
      reasons: [
        rem30 <= 0
          ? `30-day attempt count (${input.attempts_last_30d}) reached Mastercard's ${MC_30D}-attempt threshold.`
          : `24-hour attempt count (${input.attempts_last_24h}) reached Mastercard's ${MC_24H}-attempt threshold.`,
      ],
      recommended_next_step: `Pause automated retries. Resume only after earlier attempts fall outside the rolling ${rem30 <= 0 ? '30-day' : '24-hour'} window; how long that takes depends on when those attempts were made.`,
    };
  }

  const reasons: string[] = [];
  let waitHours = rg.min_cooldown_seconds !== null ? Math.max(1, Math.round(rg.min_cooldown_seconds / 3600)) : 24;
  if (mac && MC_TIMED_MAC_HOURS[mac]) {
    waitHours = Math.max(waitHours, MC_TIMED_MAC_HOURS[mac]!);
    reasons.push(`Mastercard timed MAC ${mac}: wait at least ${MC_TIMED_MAC_HOURS[mac]} hours before retrying.`);
  }
  reasons.push(
    `Soft decline: ${input.attempts_last_24h}/${MC_24H} attempts in 24 hours and ${input.attempts_last_30d}/${MC_30D} in 30 days against Mastercard's excess-attempt thresholds.`
  );
  return {
    ...base,
    allowed_to_retry: true,
    decision_code: 'RETRY_AFTER_COOLDOWN',
    min_wait_hours: waitHours,
    remaining_safe_attempts_30d: rem30,
    remaining_safe_attempts_24h: rem24,
    fee_exposure: `None while staying within the thresholds${mac && MC_TIMED_MAC_HOURS[mac] ? ' and the MAC cooldown' : ''}. ${MC_TPE_FEE}`,
    reasons,
    recommended_next_step: `Schedule the next retry no earlier than +${waitHours}h and keep the transaction data unchanged between attempts.`,
  };
}

function evaluateOtherNetwork(ctx: Ctx, network: string): NetworkRetryDecision {
  const { diag, input } = ctx;
  const eff = diag.effective_diagnosis!;
  const rg = diag.canonical!.retry_guidance;
  const base = {
    network,
    rule_summary: `No Visa or Mastercard retry rules applied. Check ${network}'s and your acquirer's retry rules.`,
    min_wait_hours: null,
    remaining_safe_attempts_30d: null,
    remaining_safe_attempts_24h: null,
    fee_exposure: `Not assessed: this tool has no retry-fee data for ${network}.`,
  };
  if (eff.retry_strategy === 'never') {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'STOP_NOT_RECOMMENDED',
      reasons: [`"${eff.canonical_id}" is not expected to succeed on retry; this tool recommends not retrying automatically.`],
      recommended_next_step: 'Do not retry automatically; ask the customer to contact their card issuer or use another payment method.',
    };
  }
  if (eff.retry_strategy === 'after_sca_challenge') {
    return {
      ...base,
      allowed_to_retry: true,
      decision_code: 'STEP_UP_SCA_REQUIRED',
      min_wait_hours: 0,
      reasons: ['Authentication required: complete 3DS before retrying.'],
      recommended_next_step: stepUpNextStep(input.transaction_type),
    };
  }
  if (eff.retry_strategy === 'after_data_fix' || eff.retry_strategy === 'account_updater_first') {
    return {
      ...base,
      allowed_to_retry: false,
      decision_code: 'FIX_DATA_BEFORE_RETRY',
      reasons: ['Resubmitting identical data will repeat the decline.'],
      recommended_next_step: 'Correct the card data or obtain updated credentials before a single fresh attempt.',
    };
  }
  const waitHours = rg.min_cooldown_seconds !== null ? Math.max(1, Math.round(rg.min_cooldown_seconds / 3600)) : 24;
  return {
    ...base,
    allowed_to_retry: true,
    decision_code: 'RETRY_AFTER_COOLDOWN',
    min_wait_hours: waitHours,
    reasons: ['Soft decline; attempt limits for this network are not modelled by this tool.'],
    recommended_next_step: `Schedule the next retry no earlier than +${waitHours}h.`,
  };
}

function approvedDecision(ctx: Ctx, network: string): NetworkRetryDecision {
  const { diag } = ctx;
  const eff = diag.effective_diagnosis!;
  const rg = diag.canonical!.retry_guidance;
  return {
    network,
    allowed_to_retry: false,
    decision_code: 'NO_RETRY_NEEDED_APPROVED',
    min_wait_hours: null,
    remaining_safe_attempts_30d: null,
    remaining_safe_attempts_24h: null,
    fee_exposure: 'None ($0).',
    rule_summary:
      network === 'visa'
        ? rg.network_limits.visa.notes
        : network === 'mastercard'
          ? rg.network_limits.mastercard.mac_override_guidance
          : 'Approval: no retry rules apply.',
    reasons: ['Response indicates approval or $0 verification success (not a decline).'],
    recommended_next_step:
      eff.canonical_id === 'partial_approval'
        ? 'Collect the remaining balance with another payment method or explicitly reverse the partial authorization.'
        : 'Proceed with fulfillment/storage; do not retry.',
  };
}

export function checkRetryPolicy(rawInput: CheckRetryPolicyInput): RetryPolicyDecision {
  assertNoPanInput(rawInput, 'check_retry_policy');
  const input = CheckRetryPolicyInputSchema.parse(rawInput);

  const diag = explainDecline({
    code: input.code,
    provider: input.provider,
    network: input.network,
    mastercard_mac: input.mastercard_mac,
    region: input.region,
    cross_border: input.cross_border,
  });

  const notes: string[] = [...diag.notes];
  if (input.transaction_type === 'unknown') {
    notes.push(
      'transaction_type not given: guidance covers both customer-initiated (CIT) and merchant-initiated (MIT) cases where they differ. Pass CIT or MIT for a single answer.'
    );
  }

  if (!diag.matched || !diag.canonical || !diag.effective_diagnosis) {
    return {
      allowed_to_retry: false,
      decision_code: 'FIX_DATA_BEFORE_RETRY',
      canonical_id: null,
      network: input.network ?? null,
      transaction_type: input.transaction_type,
      by_network: {},
      notes: [...notes, 'Code not recognized in this registry; do not blind-retry unrecognized response codes.'],
      recommended_next_step: 'Inspect raw gateway/processor logs and provide the exact provider namespace.',
    };
  }

  // Card network: only what the caller stated (network, a card-network provider, or a MAC, which implies Mastercard),
  // or a single-network entry under a provider the caller named. A network guessed from the registry lookup order
  // (code given without provider) is not used: both Visa and Mastercard are shown instead.
  const pe = diag.primary_entry;
  const network =
    diag.context.network_source !== 'matched_entry' && diag.context.network_source !== 'unknown'
      ? diag.context.network
      : input.provider && pe && pe.network_scope.length === 1
        ? pe.network_scope[0]!
        : null;

  const networks = network ? [network] : ['visa', 'mastercard'];
  if (!network) {
    notes.push('Card network not given: Visa and Mastercard guidance are shown separately. Pass network for a single answer.');
  }

  const ctx: Ctx = { diag, input };
  const isApproval =
    diag.effective_diagnosis.decline_class === 'approved' || diag.effective_diagnosis.decline_class === 'approved_conditional';
  const by_network: Record<string, NetworkRetryDecision> = {};
  for (const n of networks) {
    by_network[n] = isApproval
      ? approvedDecision(ctx, n)
      : n === 'visa'
        ? evaluateVisa(ctx)
        : n === 'mastercard'
          ? evaluateMastercard(ctx)
          : evaluateOtherNetwork(ctx, n);
  }

  const decisions = Object.values(by_network);
  const codes = new Set(decisions.map((d) => d.decision_code));
  const single = decisions.length === 1 ? decisions[0]! : null;
  return {
    allowed_to_retry: decisions.every((d) => d.allowed_to_retry),
    decision_code: codes.size === 1 ? decisions[0]!.decision_code : 'DEPENDS_ON_NETWORK',
    canonical_id: diag.effective_diagnosis.canonical_id,
    network,
    transaction_type: input.transaction_type,
    by_network,
    notes,
    recommended_next_step: single
      ? single.recommended_next_step
      : codes.size === 1
        ? isApproval
          ? decisions[0]!.recommended_next_step
          : `${decisions[0]!.recommended_next_step} Limits and fees differ by network: see by_network.`
        : 'The answer depends on the card network: see by_network.visa and by_network.mastercard, or pass network for a single answer.',
  };
}
