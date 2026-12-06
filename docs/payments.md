# Reader contributions

`/support` lets readers contribute to hosting, scanning and preservation. It is
off by default: a gateway appears only after its server-side keys are set (see
`.env.example`). With no gateway configured the page asks visitors to write in.

## Gateways

| Gateway | Region        | Flow                                                     | Confirmed by                                                                              |
| ------- | ------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Stripe  | International | Checkout Session. Covers cards, Apple Pay and Google Pay | Signed `checkout.session.completed` webhook with matching session id, amount and currency |
| eSewa   | Nepal         | ePay v2 signed form POST                                 | Valid HMAC on the returned `data` **and** eSewa's status API using the stored amount      |
| Khalti  | Nepal         | KPG-2 `epayment/initiate` → hosted page                  | `epayment/lookup` returns `Completed` with the stored amount in paisa                     |

About PhonePe, Google Pay and Fonepay:

- **PhonePe** and **Google Pay UPI** are Indian UPI apps. They don't take payments for Nepali merchants. International readers can use Google Pay through Stripe.
- **Fonepay** is Nepal's bank QR network. It is not built yet: it needs a merchant agreement through a member bank, and its integration specification is only given to approved merchants. The plan is to add it as a fourth provider in `src/lib/server/payments.ts` once credentials exist.

## Server rules

- Amounts are whole units (NPR ≥ 10, Stripe ≥ 1, ≤ 1,000,000) validated on the server and stored in minor units.
- A contribution moves `pending → paid | failed` exactly once (`UPDATE … WHERE status='pending'`).
- The browser's return URL never marks anything paid on its own. Each provider's own confirmation is required.
- No card, wallet, name or e-mail details are stored. Signed-in contributors are linked by user id only. The admin list (`GET /api/support/contributions`) omits it.
- Stripe webhooks carry no browser `Origin`, so they pass the API origin check. Their authenticity comes from the signature.

## Schema

`migrations/003-contributions.sql` is additive. Review it, then run it with `npm run db:migrate`, as with `001` and `002`. `migrate()` applies every `NNN-name.sql` file in order. PGlite development does this automatically.

## Before going live (needs explicit authorization)

1. Test each gateway in its sandbox end to end. eSewa's signature format was written from memory of the ePay v2 docs. Its published example could not be fetched from this environment, so confirm it against the sandbox.
2. Register the Stripe webhook endpoint and handle `checkout.session.async_payment_succeeded` if delayed payment methods are enabled. Only immediate methods are handled now.
3. Pending eSewa/Khalti payments whose readers never return are not reconciled yet. Add a periodic status check before relying on totals.
4. Set `ESEWA_ENV=live` / `KHALTI_ENV=live` and live keys only after approval.
5. Mobile: payments return to the web origin (`PUBLIC_APP_ORIGIN`). This has not been tested on devices.
