/**
 * Provides a Postgres for tests. CI sets TEST_DATABASE_URL (service
 * container). Locally, an embedded Postgres 17 is started in data/test-pg.
 */
import { mkdirSync } from 'node:fs';
import type { TestProject } from 'vitest/node';

let stop: (() => Promise<void>) | null = null;

export async function setup(project: TestProject): Promise<void> {
  let url = process.env['TEST_DATABASE_URL'];
  if (!url) {
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const dir = './data/test-pg';
    mkdirSync('./data', { recursive: true });
    const pg = new EmbeddedPostgres({
      databaseDir: dir,
      user: 'arena',
      password: 'arena-test-only',
      port: 55433,
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    await pg.initialise().catch(() => {}); // already initialised on re-runs
    await pg.start();
    stop = () => pg.stop();
    url = 'postgres://arena:arena-test-only@127.0.0.1:55433/postgres';
  }
  project.provide('testDatabaseUrl', url);
}

export async function teardown(): Promise<void> {
  await stop?.();
}

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string;
  }
}
