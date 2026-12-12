# Third-Party Notices & Open-Source Attributions

The descriptions, composite rules and retry guidance in `paydecline-mcp` were written for this project and are licensed under MIT.

The following open-source projects were consulted as references for code names and taxonomies. Only `stripe-go`, `paddle-node-sdk` and `paypal-rest-api-specifications` are read by the drift-check script; the others were consulted manually:

1. **Juspay Hyperswitch** — Apache License 2.0 (`https://github.com/juspay/hyperswitch`)  
   Referenced for standardized error category taxonomy architecture.
2. **PayPal REST API Specifications** — Apache License 2.0 (`https://github.com/paypal/paypal-rest-api-specifications`)  
   Referenced for PayPal Orders v2 processor response, advice, AVS, and CVV code enumerations.
3. **Stripe OpenAPI & stripe-go** — MIT License (`https://github.com/stripe/openapi`, `https://github.com/stripe/stripe-go`)  
   Referenced for Stripe decline and advice code tokens.
4. **Paddle Node SDK** — Apache License 2.0 (`https://github.com/PaddleHQ/paddle-node-sdk`)  
   Referenced for Paddle Billing payment failure code tokens.
5. **Square Connect API Specification** — Apache License 2.0 (`https://github.com/square/connect-api-specification`)  
   Referenced for Square Payments ErrorCode tokens.
6. **Adyen OpenAPI** — MIT License (`https://github.com/Adyen/adyen-openapi`)  
   Referenced for CheckoutService response schema structures.
7. **Braintree Node SDK** — MIT License (`https://github.com/braintree/braintree_node`)  
   Referenced for gateway rejection reason enumerations.
8. **ActiveMerchant** — MIT License (`https://github.com/activemerchant/active_merchant`)  
   Referenced for cross-checking AVS and CVV single-letter code inventories.

Licenses above were checked against each repository's license file on 2026-12-12.

## Other public references (not open source; not redistributed)

Code meanings and retry rules were also checked against publicly available documents that are not open source. No text from them is reproduced beyond short code labels; the specific document checked for each entry is listed in that entry's `provenance.sources`:

- Visa Core Rules and Visa Product and Service Rules (public edition, 24 Oct 2026), including Table 7-2 retry categories and the AVS participation rules.
- Mastercard Developers network response code pages.
- EMVCo EMV 3-D Secure specification (via public references to the protocol values).
- Official documentation of Stripe, Adyen, Checkout.com, PayPal / Braintree, Square and Paddle.
- PayPal's "Avoid excessive retries penalties" page, for the Visa and Mastercard retry fee figures.
- Published acquirer and gateway code tables (for example Worldpay, Cybersource, TabaPay, DNA Payments) where a network does not publish its codes.

No copyleft (GPL/AGPL) source code or copyrighted vendor prose is copied into this repository.
