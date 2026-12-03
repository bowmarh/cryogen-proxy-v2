# Moving the club app to Hostinger (club.cryogen.team)

The app runs on Hostinger as a Node.js site at **https://club.cryogen.team** (entry file `hostinger.js`, deployed from `main`). The old address,
`club.cryo-gen.team`, is served by Vercel and becomes a redirect to the new one at cutover. **Do not merge the pull request that holds this file until
step 1 is finished and step 2's checks pass**: merging it also changes the default address in the code and turns the Vercel app into a redirect.

The app allows browser requests from one address only (`SITE_URL`), so there must be one main address.

## 1. Settings on the Hostinger site (hPanel → Websites → club.cryogen.team → Node.js → Environment variables)
Copy the values from Vercel (Settings → Environment Variables). Hostinger's API cannot read or safely add single values, so do this by hand, one at a time.
Needed: `SITE_URL` (`https://club.cryogen.team`), `WP_SSO_SECRET`, `WP_SYNC_SECRET`, `WP_API_USER`, `WP_API_APP_PASSWORD`, `REQUIRE_MEMBER_LOGIN`,
`STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_GUILD_ID`,
`DISCORD_PUBLIC_KEY`, `DISCORD_ROLE_FULL`, `DISCORD_ROLE_ASSOCIATE`, every `DISCORD_WEBHOOK_*`, `ANTHROPIC_API_KEY`, `ZWIFTRACING_API_KEY`, `ZRA_API_KEY`
(and `ZRA_API_KEY_2`), `GOOGLE_SERVICE_ACCOUNT_JSON`, `HOSTINGER_MAIL_TOKEN`, `HOSTINGER_MAIL_MAILBOX_ID`, `VAPID_PUBLIC_KEY` (and its private key),
`RIDE_COVER_WEBHOOK_URL`, `RIDES_SCRIPT_URL`, the Redis settings (`KV_*`/`REDIS_URL`), `CRON_SECRET`, `OWNER_PASSWORD`, `MOD_PASSWORD`, `ADMIN_PASSWORD`,
`SESSION_SECRET`, `AUTH_ENC_KEY`, `ALERT_EMAIL`, `BLUESKY_*`. Saving restarts the app.

## 2. Check the new site before switching anything
`/api/auth/status` must say `"sso": true` and `"requireLogin": true`; sign in as a member and as staff; open Studio and press each Test button.

## 3. Cutover (the same day, in this order)
1. Merge this pull request (code and docs use the new address; the old address redirects).
2. WordPress (repo `Team-CRYO-GEN`): `mu-plugins/cryogen-club-sync.php` → `CRYOGEN_SYNC_URL`, and `plugins/cryogen-portal` → `CLUB_APP_URL`. Upload both.
3. Stripe (live mode) → Developers → Webhooks → edit the endpoint URL to `https://club.cryogen.team/api/stripe/webhook` (the signing secret stays).
4. Discord Developer Portal: the Interactions Endpoint URL, and add `https://club.cryogen.team/...` to the OAuth2 redirect addresses.
5. GitHub → Settings → Variables: set `CRON_SITE_URL` to `https://club.cryogen.team` (the workflows now default to it).

## 4. After
Riders reinstall the home-screen app and sign in again (installs, push subscriptions and sign-ins belong to an address). Keep the Vercel app, now only
redirecting, for a few weeks, then remove it. Calendar subscriptions keep working: their event IDs deliberately still end in `@club.cryo-gen.team`.
