/**
 * Versioned Terms. Each version is a markdown file `vN.md`; the published
 * text (after company placeholders are filled) is hashed, and acceptances
 * store version + hash so we can prove exactly which text a player accepted.
 * Changing the text of an already-published version is refused at boot.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Queryable } from '../db/db.js';

export interface TermsDoc {
  version: number;
  markdown: string;
  hash: string;
}

export function loadTerms(dir: string, vars: Record<string, string>): TermsDoc {
  const versions = readdirSync(dir)
    .map((f) => /^v(\d+)\.md$/.exec(f))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
  const version = versions.at(-1);
  if (version === undefined) throw new Error(`no terms found in ${dir}`);
  const raw = readFileSync(join(dir, `v${version}.md`), 'utf8');
  const markdown = raw.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => vars[k] ?? `{{${k}}}`);
  const hash = createHash('sha256').update(markdown, 'utf8').digest('hex');
  return { version, markdown, hash };
}

/** Record the current version; refuse to boot if its published text changed. */
export async function publishTerms(q: Queryable, t: TermsDoc): Promise<void> {
  await q.query(
    'INSERT INTO terms_versions (version, content_hash) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING',
    [t.version, t.hash],
  );
  const r = await q.query<{ content_hash: string }>(
    'SELECT content_hash FROM terms_versions WHERE version = $1',
    [t.version],
  );
  if (r.rows[0]?.content_hash !== t.hash) {
    throw new Error(
      `Terms v${t.version} text differs from the published version. Publish changes as v${t.version + 1}.`,
    );
  }
}
