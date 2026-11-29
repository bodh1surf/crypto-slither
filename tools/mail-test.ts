/**
 * Send one test email with the configured provider, to check the MAIL_* settings
 * before real players rely on them.
 *
 *   pnpm mail:test you@example.com
 *
 * Reads MAIL_PROVIDER, MAIL_API_KEY, MAIL_FROM and MAIL_REPLY_TO from the environment,
 * else from apps/server/.env. Refuses MAIL_PROVIDER=log, which sends nothing.
 *
 * Before your domain is verified in Resend you can test with
 * MAIL_FROM="Snake Arena <onboarding@resend.dev>", but Resend then only delivers to
 * the email address of your own Resend account.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createLogger } from '../apps/server/src/logger.js';
import { createMailer } from '../apps/server/src/mail/mailer.js';
import { isPlaceholderSender } from '../apps/server/src/mail/sender.js';

/** apps/server/.env read with Node's own parser (the one the server's --env-file uses: quotes, # comments). */
function fromEnvFile(): Record<string, string> {
  const file = 'apps/server/.env';
  if (!existsSync(file)) return {};
  return parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
}

const file = fromEnvFile();
const get = (k: string): string | undefined => process.env[k] || file[k] || undefined;
const provider = get('MAIL_PROVIDER') ?? 'log';
const to = process.argv[2];

if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
  console.error('usage: pnpm mail:test <your email address>');
  process.exit(1);
}
if (provider !== 'resend' && provider !== 'postmark') {
  console.error(
    `MAIL_PROVIDER is "${provider}", so nothing would be sent. Set MAIL_PROVIDER=resend, MAIL_API_KEY and MAIL_FROM first.`,
  );
  process.exit(1);
}

const from = get('MAIL_FROM') ?? '';
if (isPlaceholderSender(from)) {
  console.error(
    'Set MAIL_FROM to an address on your verified domain, e.g. "Snake Arena <no-reply@mail.yourdomain.com>",\n' +
      'or "Snake Arena <onboarding@resend.dev>" to test before the domain is verified (delivers to your own Resend email only).',
  );
  process.exit(1);
}

const mailer = createMailer(
  {
    MAIL_PROVIDER: provider,
    MAIL_API_KEY: get('MAIL_API_KEY'),
    MAIL_FROM: from,
    MAIL_REPLY_TO: get('MAIL_REPLY_TO'),
  },
  createLogger('info'),
);

try {
  await mailer.send({
    to,
    subject: 'Snake Arena test email',
    text: 'This is a test from pnpm mail:test. If you can read it, email is set up.',
    html: '<p>This is a test from <code>pnpm mail:test</code>. If you can read it, email is set up.</p>',
    kind: 'test',
  });
  console.log(`Sent to ${to} with ${provider}. Check the inbox (and spam folder).`);
} catch (err) {
  console.error(`Not sent: ${(err as Error).message}`);
  process.exit(1);
}
