import { en, type CopyKey } from './en.js';

const dict: Record<CopyKey, string> = en;

/** Look up a UI string and fill {placeholders}. Single entry point for future i18n. */
export function t(key: CopyKey, vars: Record<string, string> = {}): string {
  return dict[key].replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? '');
}
