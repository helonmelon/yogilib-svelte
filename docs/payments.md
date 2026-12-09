# Reader contributions

`/support` lets readers contribute to hosting, scanning and preservation. It is
off by default: a gateway appears only after its server-side keys are set (see
`.env.example`). With no gateway configured the page asks visitors to write in.

## Gateways

| Gateway  | Region        | Flow                                                                               | Confirmed by                                                                                                                                                        |
| -------- | ------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stripe   | International | Checkout Session. Covers cards, Apple Pay and Google Pay                           | Signed `checkout.session.completed` webhook with matching session id, amount and currency                                                                           |
| eSewa    | Nepal         | ePay v2 signed form POST                                                           | Valid HMAC on the returned `data` **and** eSewa's status API using the stored amount                                                                                |
| Khalti   | Nepal         | KPG-2 `epayment/initiate` → hosted page                                            | `epayment/lookup` returns `Completed` with the stored amount in paisa                                                                                               |
| Razorpay | India (INR)   | Payment Link → hosted page with UPI (PhonePe, Google Pay, BHIM), cards, netbanking | Valid callback HMAC (`link_id\|reference_id\|status\|payment_id`) **and** `GET /v1/payment_links/:id` returns `paid` with the stored amount, currency and reference |

About PhonePe, Google Pay and Fonepay:

- **PhonePe** and **Google Pay UPI** are Indian UPI apps. They don't take payments for Nepali merchants, so they are offered to donors in India through Razorpay (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`), shown on `/support` under "From India (UPI)". Razorpay needs an Indian business entity or a partner that holds one; confirm eligibility before applying. International readers can use Google Pay through Stripe.
- **Fonepay** is Nepal's bank QR network. It is not built yet: it needs a merchant agreement through a member bank, and its integration specification is only given to approved merchants. The plan is to add it as a fourth provider in `src/lib/server/payments.ts` once credentials exist.

## Server rules

- Amounts are whole units (NPR ≥ 10, Stripe ≥ 1, ≤ 1,000,000) validated on the server and stored in minor units.
- A contribution moves `pending → paid | failed` exactly once (`UPDATE … WHERE status='pending'`).
- The browser's return URL never marks anything paid on its own. Each provider's own confirmation is required.
- No card, wallet, name or e-mail details are stored. Signed-in contributors are linked by user id only. The admin list (`GET /api/support/contributions`) omits it.
- `confirm()` in `payments.ts` is the one place that asks a provider about a stored contribution, from our own amount and reference only. The return handlers check the provider's signature first and then call it. So does reconciliation.
- **Reconciliation.** `POST /api/support/reconcile` (admins; button on `/support` when something is pending) re-checks contributions pending for more than 15 minutes with their provider. Paid results win. Anything still unknown after 48 hours is marked failed so totals stay honest. Run it by hand for now; a scheduled run belongs to the bare-Linux appliance (vision stage 6).
- Stripe webhooks carry no browser `Origin`, so they pass the API origin check. Their authenticity comes from the signature.

## Schema

`migrations/003-contributions.sql` is additive. Review it, then run it with `npm run db:migrate`, as with `001` and `002`. `migrate()` applies every `NNN-name.sql` file in order. PGlite development does this automatically.

## Before going live (needs explicit authorization)

1. Test each gateway in its sandbox end to end. eSewa's signature format was written from memory of the ePay v2 docs. Its published example could not be fetched from this environment, so confirm it against the sandbox.
2. Register the Stripe webhook endpoint and handle `checkout.session.async_payment_succeeded` if delayed payment methods are enabled. Only immediate methods are handled now.
3. Razorpay was written from its published Payment Links API (create, fetch, callback signature). Confirm the callback query names and signature string against test mode, and whether UPI shows on test-mode links for the account.
4. Schedule `POST /api/support/reconcile` (or call it after deploys) once real money moves; until then it is a manual admin button.
5. Set `ESEWA_ENV=live` / `KHALTI_ENV=live` and live keys (Stripe `sk_live`, Razorpay `rzp_live`) only after approval.
6. Mobile: payments return to the web origin (`PUBLIC_APP_ORIGIN`). This has not been tested on devices.
