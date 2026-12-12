/**
 * Card-number (PAN) input guard: a safety net that rejects card-like inputs. Not a PCI DSS compliance control.
 * Rejects any input containing a Luhn-valid 13-19 digit sequence (potential PAN)
 * so cardholder data never enters diagnostic outputs or logs.
 */

export function passesLuhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const PAN_CANDIDATE_RE = /\d(?:[\s-]?\d){12,18}/g;

export function containsPotentialPan(input: string): boolean {
  const matches = input.match(PAN_CANDIDATE_RE);
  if (!matches) return false;
  for (const m of matches) {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      return true;
    }
  }
  return false;
}

export function assertNoPanInput(value: unknown, fieldName = 'input'): void {
  if (typeof value === 'string') {
    if (containsPotentialPan(value)) {
      throw new Error(
        `Card-number input guard rejected ${fieldName}: detected a Luhn-valid 13-19 digit sequence resembling a card number (PAN). Never pass full card numbers, CVV/CVC, or 3DS OTP codes to paydecline-mcp.`
      );
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assertNoPanInput(v, `${fieldName}.${k}`);
    }
  }
}

export function redactPotentialPans(text: string): { sanitized: string; redactedCount: number } {
  let redactedCount = 0;
  const sanitized = text.replace(PAN_CANDIDATE_RE, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      redactedCount += 1;
      return '[REDACTED_PAN]';
    }
    return match;
  });
  return { sanitized, redactedCount };
}
