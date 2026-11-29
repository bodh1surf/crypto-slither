import { en, type CopyKey } from './en.js';

const dict: Record<CopyKey, string> = en;

/** Look up a UI string and fill {placeholders}. Single entry point for future i18n. */
export function t(key: CopyKey, vars: Record<string, string> = {}): string {
  // Keys built at runtime (`entryReject_${reason}`) may not exist: never throw in a message handler.
  const s = (dict as Record<string, string | undefined>)[key] ?? dict.somethingWrong;
  return s.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? '');
}
