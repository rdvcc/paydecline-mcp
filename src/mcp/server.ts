#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ExplainDeclineInputSchema,
  TranslateCodeInputSchema,
  CheckRetryPolicyInputSchema,
  ValidateBillingAddressInputSchema,
  CalculateAuthBufferInputSchema,
} from '../schemas/tools.js';
import { explainDecline } from '../engine/explain.js';
import { translateCode } from '../engine/translate.js';
import { checkRetryPolicy } from '../engine/retry.js';
import { validateBillingAddress } from '../engine/address.js';
import { calculateAuthBuffer } from '../engine/buffer.js';
import { loadDataset } from '../engine/index-loader.js';

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export function createPayDeclineServer(): McpServer {
  // Pre-warm compiled offline dataset on startup
  loadDataset();

  const server = new McpServer({
    name: 'paydecline-mcp',
    version: '1.0.0',
  });

  server.registerTool(
    'explain_decline_code',
    {
      title: 'Explain Payment Decline Code',
      description:
        'Diagnose a payment decline or response code across ISO 8583 (1987/2023), Visa, Mastercard, Mastercard MAC, Amex, Discover/UnionPay, Stripe, Adyen, Braintree, PayPal, Checkout.com, Square, Paddle, AVS, CVV2, and EMV 3DS2. Supports composite multi-signal reasoning (MAC, AVS, CVV, 3DS2, ECI, region, virtual/prepaid context). Read-only and offline; never accepts card numbers (PANs).',
      inputSchema: ExplainDeclineInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const result = explainDecline(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
        };
      }
    }
  );

  server.registerTool(
    'translate_decline_code',
    {
      title: 'Translate Decline Code Across Gateways and Networks',
      description:
        'Translate a decline or response code from one payment gateway or card-network namespace into equivalent codes across other gateways and ISO 8583 / Visa / Mastercard / EMV 3DS2 standards via a canonical reason hub, with mapping confidence and fidelity labels.',
      inputSchema: TranslateCodeInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const result = translateCode(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
        };
      }
    }
  );

  server.registerTool(
    'check_retry_policy',
    {
      title: 'Conservative Visa & Mastercard Retry Guidance',
      description:
        'Conservative retry guidance for a declined authorization, given separately for Visa and Mastercard. Visa: Table 7-2 categories (Category 1 = never reattempt; Categories 2-4 = up to 20 reattempts in 30 days, CIT and MIT counted separately; this tool stops at 15). Mastercard: excess-attempt thresholds (10 in 24 hours, 35 in 30 days), MAC 03/21 (do not retry; a retry within 30 days that is declined again with MAC 03 or 21 is charged a fee) and MAC 24-30 timed waits. MAC is used only for Mastercard. Fee figures follow the retry-fee table published by PayPal. Not legal or scheme-compliance advice.',
      inputSchema: CheckRetryPolicyInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const result = checkRetryPolicy(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
        };
      }
    }
  );

  server.registerTool(
    'validate_billing_address',
    {
      title: 'Validate Billing Address Format for AVS',
      description:
        'Validate the structural formatting of a user-supplied billing address against Address Verification Service (AVS) rules (house-number presence, ASCII, US state / Canadian province codes, postal-code formats, and a note when the country is outside the Visa mandatory-AVS regions). Strictly a format validator, never generates addresses.',
      inputSchema: ValidateBillingAddressInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const result = validateBillingAddress(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
        };
      }
    }
  );

  server.registerTool(
    'calculate_auth_buffer',
    {
      title: 'Calculate Pre-Authorization & Cross-Border FX Balance Buffer',
      description:
        'Calculate the recommended minimum and safe card balance to prevent insufficient-funds (DE39 51) or partial-approval (DE39 10) declines after accounting for cross-currency FX spread, issuer FX fees, sales tax/VAT, active pending holds, and scenario verification holds. Scenario cushions and hold values are heuristic assumptions.',
      inputSchema: CalculateAuthBufferInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const result = calculateAuthBuffer(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
        };
      }
    }
  );

  return server;
}

async function main() {
  const server = createPayDeclineServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.js') || process.argv[1].endsWith('server.ts') || process.argv[1].includes('paydecline-mcp'));

if (isDirectRun) {
  main().catch((err) => {
    console.error('[paydecline-mcp] fatal error:', err);
    process.exit(1);
  });
}
