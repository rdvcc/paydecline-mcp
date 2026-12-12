import type { z } from 'zod';
import { ValidateBillingAddressInputSchema } from '../schemas/tools.js';
import { assertNoPanInput } from './pan-guard.js';

export type ValidateBillingAddressInput = z.infer<typeof ValidateBillingAddressInputSchema>;

const US_STATES = new Set([
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD',
  'MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC',
  'SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC','PR','VI','GU','AS','MP',
]);

const CA_PROVINCES = new Set(['AB','BC','MB','NB','NL','NS','NT','NU','ON','PE','QC','SK','YT']);

const POSTAL_REGEX: Record<string, { re: RegExp; hint: string }> = {
  US: { re: /^\d{5}(?:-\d{4})?$/, hint: 'US ZIP must be 5 digits (12345) or ZIP+4 (12345-6789).' },
  CA: { re: /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d$/i, hint: 'Canadian postal code format: A1A 1A1.' },
  GB: { re: /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i, hint: 'UK postcode format: e.g. SW1A 1AA.' },
  DE: { re: /^\d{5}$/, hint: 'German PLZ must be 5 digits.' },
  FR: { re: /^\d{5}$/, hint: 'French postal code must be 5 digits.' },
  SG: { re: /^\d{6}$/, hint: 'Singapore postal code must be 6 digits.' },
  JP: { re: /^\d{3}-?\d{4}$/, hint: 'Japanese postal code format: 123-4567.' },
  AU: { re: /^\d{4}$/, hint: 'Australian postcode must be 4 digits.' },
  NL: { re: /^\d{4}\s?[A-Z]{2}$/i, hint: 'Dutch postcode format: 1234 AB.' },
  ES: { re: /^\d{5}$/, hint: 'Spanish postal code must be 5 digits.' },
  BR: { re: /^\d{5}-?\d{3}$/, hint: 'Brazilian CEP format: 12345-678.' },
};

/**
 * Countries whose Visa issuers must participate in AVS (Visa Core Rules §10.11.1.2, 24 Oct 2026 edition):
 * US, Canada, the Europe Region, the AP Region countries Australia, New Zealand and Singapore, and from
 * 24 Oct 2026 the LAC countries Argentina, Brazil, Mexico, Paraguay, Peru, Puerto Rico and Uruguay.
 * The Europe Region is represented here by the EEA, GB and CH only; it may include further countries.
 * Mastercard and American Express AVS coverage differs and is not modelled.
 */
const EEA_COUNTRIES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU',
  'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO',
];
const AVS_MANDATED_COUNTRIES = new Set([
  'US', 'CA',
  ...EEA_COUNTRIES, 'GB', 'CH',
  'AU', 'NZ', 'SG',
  'AR', 'BR', 'MX', 'PY', 'PE', 'PR', 'UY',
]);

export interface BillingAddressValidationResult {
  valid_for_avs: boolean;
  country_code: string;
  avs_participation: 'full_avs' | 'partial_or_non_avs';
  extracted_avs_signals: {
    street_numeric_tokens: string[];
    postal_alphanumeric: string;
    normalized_street_line1: string;
    street_line1_length: number;
  };
  errors: string[];
  warnings: string[];
  recommendations: string[];
}

export function validateBillingAddress(rawInput: ValidateBillingAddressInput): BillingAddressValidationResult {
  assertNoPanInput(rawInput, 'validate_billing_address');
  const input = ValidateBillingAddressInputSchema.parse(rawInput);

  const country = input.country_code.toUpperCase();
  const street1 = input.street_line1.trim();
  const postal = input.postal_code.trim();
  const state = input.state_or_province?.trim().toUpperCase();

  const errors: string[] = [];
  const warnings: string[] = [];
  const recommendations: string[] = [];

  const numericTokens = street1.match(/\d+/g) ?? [];
  const postalAlnum = postal.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const isCoreAvs = AVS_MANDATED_COUNTRIES.has(country);

  if (isCoreAvs && numericTokens.length === 0) {
    errors.push('Primary street line contains no house/building number; AVS compares numeric digits in street_line1 and will likely return Z or N.');
  }

  if (/[^\x20-\x7E]/.test(street1) || /[^\x20-\x7E]/.test(input.city)) {
    warnings.push('Non-ASCII characters detected. Legacy ISO 8583 / AVS switches may strip or corrupt diacritics and CJK characters; use ASCII transliteration.');
  }

  if (street1.length > 20) {
    warnings.push('Some processors truncate the AVS street field; keep the house/building number at the start of street_line1.');
  }

  if (country === 'US') {
    if (!state || !US_STATES.has(state)) {
      errors.push('US billing addresses require a valid 2-letter ISO 3166-2 state abbreviation (e.g. CA, NY, TX, DE).');
    }
    if (postal.includes('-') && postal.length === 10) {
      warnings.push('Some gateways compare only the 5-digit ZIP prefix; if AVS fails on ZIP+4, retry with the 5-digit base ZIP.');
    }
  } else if (country === 'CA') {
    if (!state || !CA_PROVINCES.has(state)) {
      errors.push('Canadian billing addresses require a valid 2-letter province code (e.g. ON, BC, QC).');
    }
  }

  const postalRule = POSTAL_REGEX[country];
  if (postalRule && !postalRule.re.test(postal)) {
    errors.push(`Postal code "${postal}" does not match ${country} format. ${postalRule.hint}`);
  } else if (country === 'HK') {
    warnings.push("Hong Kong does not use postal codes, so a postal-code AVS check cannot match. If a checkout form insists on a value, follow that merchant's own instructions.");
  }

  if (!isCoreAvs) {
    warnings.push(
      `Visa does not require issuers in ${country} to perform AVS, so results such as G, I, U or S (reported as 'unavailable' by Stripe) are common. Ensure merchant fraud rules do not block 'unavailable'.`
    );
  }

  if (/\b(p\.?\s*o\.?\s*box|post\s+office\s+box)\b/i.test(street1)) {
    warnings.push("Some merchants' fraud rules flag PO Box billing addresses; AVS itself only compares against the address the issuer has on file.");
  }

  if (errors.length === 0) {
    recommendations.push('Formatting passes AVS structural norms. Verify that street digits and postal code match your card issuer statement verbatim.');
  } else {
    recommendations.push('Fix all reported structural errors before retrying checkout to avoid repeated AVS N declines.');
  }

  return {
    valid_for_avs: errors.length === 0,
    country_code: country,
    avs_participation: isCoreAvs ? 'full_avs' : 'partial_or_non_avs',
    extracted_avs_signals: {
      street_numeric_tokens: numericTokens,
      postal_alphanumeric: postalAlnum,
      normalized_street_line1: street1.replace(/\s+/g, ' '),
      street_line1_length: street1.length,
    },
    errors,
    warnings,
    recommendations,
  };
}
