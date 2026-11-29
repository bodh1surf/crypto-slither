# Email setup (Resend)

The server sends six kinds of email:

- email confirmation
- password reset
- withdrawal-address confirmation
- "password changed"
- "two-factor on"
- "two-factor off"

Email matters for money. Withdrawals need a confirmed address, and that confirmation arrives by email.

In real-money mode (`FLAG_MAINNET=true`), the server refuses to start unless all of these are set:

- a real provider and API key
- a sender that isn't a placeholder (`example.com`) or Resend's test sender (`resend.dev`)
- `PUBLIC_BASE_URL`

The server can't tell whether your domain is verified, so run `pnpm mail:test` to an outside address before launch (step 5).

Facts below were checked against Resend's own pages on 28 Nov 2026 (links at the end). Prices and limits change, so check the pricing page before you rely on them.

## 1. Create the account (you)

Sign up at resend.com with the business email you'll use for the game. Claude won't create accounts or handle passwords for you.

## 2. Try it straight away (before you have a domain)

You can send a test email before any DNS work. Resend only delivers it to the email address of your own Resend account.

1. In Resend, create an API key with **Sending access** and **no domain restriction**. A domain-restricted key can't use Resend's test sender. Delete this key after step 4.
2. In `apps/server/.env`, set:

   ```
   MAIL_PROVIDER=resend
   MAIL_API_KEY=re_...
   MAIL_FROM=Snake Arena <onboarding@resend.dev>
   ```

3. From the repo folder, run `pnpm mail:test <your Resend account email>`. Check the inbox and the spam folder.

Players can't get these emails until step 3 is done. Sending to anyone else is refused with a 403.

## 3. Verify your sending domain (once you've picked the name)

The examples below use `mail` as the subdomain and `yourgame.com` as your domain.

1. **Add the subdomain.** In Resend, open **Domains** and add a subdomain of your site, such as `mail.yourgame.com`.
   - Resend recommends a subdomain over the bare domain: it keeps problems with game email from affecting your main domain's reputation as much.
2. **Pick the region when you add the domain.** It can't be changed later without deleting and re-adding the domain.
   - Choose the one closest to most of your players: `us-east-1` (Virginia), `eu-west-1` (Ireland), `sa-east-1` (São Paulo) or `ap-northeast-1` (Tokyo).
   - Account data and logs are stored in the US either way.
3. **Copy the records from the domain's Records tab into your DNS.** Copy the exact values Resend shows; the ones below only show their shape.

   | Type | Name (in the `yourgame.com` zone) | Value                                               |
   | ---- | --------------------------------- | --------------------------------------------------- |
   | TXT  | `resend._domainkey.mail`          | `p=MIGf…` (your domain's DKIM key)                  |
   | MX   | `send.mail`                       | `feedback-smtp.<region>.amazonses.com`, priority 10 |
   | TXT  | `send.mail`                       | `v=spf1 include:amazonses.com ~all`                 |
   - Type the name without your root domain: `send.mail`, not `send.mail.yourgame.com`. Most DNS hosts add the `yourgame.com` part for you.
   - If you send from the bare domain instead of a subdomain, the names are just `resend._domainkey` and `send`.
   - On Cloudflare, set the records to **DNS only** (grey cloud). A proxied record never verifies.

4. **Wait for verification.** It's often done within 15 minutes but can take up to 72 hours. Resend has a "Restart verification" button if it gets stuck.
5. **After it verifies, add DMARC on your root domain:** a TXT record named `_dmarc` with `v=DMARC1; p=none; rua=mailto:<an inbox you read>;`.
   - This covers `mail.yourgame.com` too.
   - Once the reports show everything passing, tighten it to `p=quarantine`, and later `p=reject`.

## 4. Create the production API key

- Choose **Sending access** (it can only send email), and restrict it to `mail.yourgame.com`.
- You can't view the key again after you create it, so copy it straight into the server's secret settings.
- Never commit it. `.env` is gitignored.
- **If a key leaks:**
  - Delete it in Resend and create a new one.
  - Put the new key in `MAIL_API_KEY` and restart the server (settings are read when it starts).
  - Your domain and DNS records don't change.

## 5. Configure the server

```
MAIL_PROVIDER=resend
# The sending-only key from step 4.
MAIL_API_KEY=re_...
MAIL_FROM=Snake Arena <no-reply@mail.yourgame.com>
# Optional: an inbox someone reads (a bare address, no display name).
MAIL_REPLY_TO=support@yourgame.com
# Links in emails point here.
PUBLIC_BASE_URL=https://yourgame.com
# Optional: a Discord or Slack webhook URL, to be told if emails start failing. Leave empty if unused.
ALERT_WEBHOOK_URL=
```

Then send yourself a test: `pnpm mail:test you@gmail.com`. Use an address outside your own domain, to be sure delivery really works.

- **Where to run it:** `pnpm mail:test` runs from a checkout of this repo after `pnpm install`. It isn't in the production Docker image.
- **Where it reads settings:** from that shell's environment, else from `apps/server/.env`. Use the same values as production.

## 6. Plan and limits

- **Free plan: 3,000 emails a month and at most 100 a day.**
  - Every email counts, tests included.
  - **What uses an email:**
    - each email-and-password signup (the confirmation; Google sign-ups are already confirmed)
    - each new withdrawal address
    - each password reset or "send the link again"
    - each security alert
  - 100 a day is easy to pass on a launch day.
- **Pro: $20 a month for 50,000 emails, with no daily limit.** Move to Pro before launch.
  - Overage is $0.90 per 1,000, but only if a team admin turns overages on under Settings > Usage. Resend calls this "Transactional Overages" or "Transactional pay-as-you-go".
  - Overage is capped, by default at 5 times the plan. Past the cap, or with overages off, sending stops until the next billing month.
- **Rate limit:** 10 requests a second for the whole account. The server retries rate-limited sends (section 7).

## 7. What the server does when sending fails

- **Every request carries a `User-Agent`.** Resend refuses requests without one.
- **One idempotency key per email,** reused on every retry, so a retry after a timeout can't send the same email twice. Resend remembers keys for 24 hours.
- **Retried** (up to 3 tries in total, each request timing out after 10 seconds):
  - "too many requests" (429), after Resend's `retry-after` if that's 10 seconds or less (otherwise it gives up). Without a `retry-after`, it waits 1 second, then 4.
  - any server error (5xx)
  - 409 "another request with the same key is still in progress"
  - network errors and timeouts
- **Not retried:**
  - **The daily or monthly quota (429).** Waiting doesn't help: the daily quota resets at midnight UTC.
  - **Any other 4xx.** The key, the sender or the request needs fixing.
- **A final failure is logged and raises an `email_failed` alert.**
  - **Throttling:** one alert per kind of failure (status code, or "network") every 10 minutes. A problem with one recipient can't hide an outage behind it.
  - **Webhook:** the alert also goes to `ALERT_WEBHOOK_URL` if that's set.
- **The player's request still succeeds.** For example, signup works, and the player can send the confirmation link again later from Account security.

## Later, if you want it (not built)

Resend can call a webhook when an email bounces or is marked as spam (`email.bounced`, `email.complained`, `email.suppressed`). The server could then flag the address and tell the player to fix it. Ask if you want this; it needs a public webhook URL and its signing secret.

## Sources

- https://resend.com/docs/api-reference/introduction (the User-Agent rule)
- https://resend.com/docs/api-reference/emails/send-email
- https://resend.com/docs/dashboard/emails/idempotency-keys
- https://resend.com/docs/api-reference/errors
- https://resend.com/docs/api-reference/rate-limit
- https://resend.com/docs/knowledge-base/account-quotas-and-limits
- https://resend.com/pricing
- https://resend.com/docs/dashboard/domains/introduction
- https://resend.com/docs/knowledge-base/what-if-my-domain-is-not-verifying (timing, restart, Cloudflare grey cloud)
- https://resend.com/docs/knowledge-base/cloudflare (names for a subdomain)
- https://resend.com/docs/dashboard/domains/regions
- https://resend.com/docs/dashboard/domains/dmarc
- https://resend.com/docs/dashboard/api-keys/introduction
- https://resend.com/docs/api-reference/api-keys/create-api-key
- https://resend.com/docs/knowledge-base/403-error-resend-dev-domain
- https://resend.com/docs/dashboard/webhooks/event-types
