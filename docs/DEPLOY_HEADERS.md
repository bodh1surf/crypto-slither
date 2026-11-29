# Security headers when deploying

**Game server (API and socket):** it sets its own headers on every response:

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`
- `X-Frame-Options: DENY`
- `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`
- HSTS, in production only

Nothing to configure. Tested in `apps/server/test/server.test.ts`.

**Static site (the built client in `apps/client/dist`):** the host must send the headers. The canonical list is `apps/client/public/_headers`, which Cloudflare Pages and Netlify read automatically. `pnpm --filter @arena/client preview` serves the build with the same headers (except HSTS), so a content-policy problem shows up locally first.

## nginx

```nginx
location / {
  try_files $uri $uri.html $uri/ =404;   # /fees serves fees.html
  error_page 404 /404.html;                # the branded page, with a real 404 status
  add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" always;
  add_header X-Content-Type-Options nosniff always;
  add_header Referrer-Policy strict-origin-when-cross-origin always;
  add_header X-Frame-Options DENY always;
  add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=()" always;
  add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
}
```

## Notes

- **API origin:** `connect-src 'self' wss:` assumes the API is on the same origin as the site (proxied at `/api`). If the API lives on another origin, add it to `connect-src`.
- **Game socket:** it may be on its own port or host, so any `wss:` endpoint is allowed.
- **Inline styles:** `'unsafe-inline'` is only for styles, which the game sets from code and Vite injects in development. Scripts stay `'self'` only.
- **Links in emails** carry their one-time token in the URL fragment, which browsers never send in a `Referer` header.
