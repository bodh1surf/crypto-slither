/**
 * Direct messages between friends: a Messages button (bottom left of the lobby) with an
 * unread count, a panel listing conversations and friends, and a chat view with Block and
 * Report. A permanent warning reminds players that nobody should ask them for SOL.
 */
import { t } from './copy/index.js';
import { icon } from './icons.js';

interface Conversation {
  name: string;
  last: string;
  lastAt: string;
  fromMe: boolean;
  unread: number;
}
interface Msg {
  id: string;
  fromMe: boolean;
  body: string;
  at: string;
}

async function call<T>(path: string, body?: unknown): Promise<{ ok: boolean; data: T }> {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data = {} as T;
  try {
    data = (await r.json()) as T;
  } catch {
    // empty body
  }
  return { ok: r.ok, data };
}

const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text = '',
): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

export class Dms {
  private readonly button = h('button', 'dm-button');
  private readonly badge = h('span', 'dm-badge');
  private readonly panel = h('div', 'dm-panel');
  private readonly toast = h('div', 'dm-toast');
  private openWith: string | null = null;
  private pollTimer: number | null = null;

  constructor(
    private readonly signedIn: () => boolean,
    private readonly friendNames: () => Promise<string[]>,
  ) {
    this.button.append(icon('message'), h('span', '', t('messages')), this.badge);
    this.button.onclick = () => (this.panel.hidden ? this.showList() : this.close());
    this.panel.hidden = true;
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', t('messages'));
    this.toast.hidden = true;
    document.body.append(this.button, this.panel, this.toast);
    window.setInterval(() => void this.refreshUnread(), 30_000);
    this.refresh();
  }

  /** Show or hide the button for the current sign-in state, and update the badge. */
  refresh(): void {
    this.button.hidden = !this.signedIn();
    if (this.button.hidden) this.close();
    void this.refreshUnread();
  }

  /** The server says a message arrived (pushed over the game socket). */
  incoming(from: string): void {
    void this.refreshUnread();
    if (this.openWith?.toLowerCase() === from.toLowerCase()) {
      void this.showThread(from);
      return;
    }
    this.toast.textContent = t('dmFrom', { name: from });
    this.toast.hidden = false;
    window.setTimeout(() => (this.toast.hidden = true), 4000);
  }

  private async refreshUnread(): Promise<void> {
    if (!this.signedIn()) return;
    const r = await call<{ unread: number }>('/api/dms/unread');
    const n = r.ok ? r.data.unread : 0;
    this.badge.textContent = n > 0 ? String(Math.min(n, 99)) : '';
    this.badge.hidden = n === 0;
  }

  private close(): void {
    this.panel.hidden = true;
    this.openWith = null;
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private header(title: string, back?: () => void): HTMLElement {
    const bar = h('div', 'dm-head');
    if (back) {
      const b = h('button', 'icon-btn', '‹');
      b.setAttribute('aria-label', t('back'));
      b.onclick = back;
      bar.append(b);
    }
    bar.append(h('b', '', title));
    const x = h('button', 'icon-btn', '✕');
    x.setAttribute('aria-label', t('close'));
    x.onclick = () => this.close();
    bar.append(x);
    return bar;
  }

  private async showList(): Promise<void> {
    this.openWith = null;
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    const [convs, friends] = await Promise.all([
      call<{ conversations: Conversation[] }>('/api/dms'),
      this.friendNames(),
    ]);
    const list = h('div', 'dm-list');
    const seen = new Set<string>();
    for (const c of convs.ok ? convs.data.conversations : []) {
      seen.add(c.name.toLowerCase());
      const row = h('button', c.unread > 0 ? 'dm-row unread' : 'dm-row');
      const text = h('span', 'dm-row-text');
      text.append(
        h('b', '', c.name),
        h('span', 'muted', `${c.fromMe ? `${t('you')}: ` : ''}${c.last}`),
      );
      row.append(text);
      if (c.unread > 0) row.append(h('span', 'dm-badge', String(c.unread)));
      row.onclick = () => void this.showThread(c.name);
      list.append(row);
    }
    const others = friends.filter((f) => !seen.has(f.toLowerCase()));
    if (others.length > 0) list.append(h('div', 'dm-section', t('startChat')));
    for (const f of others) {
      const row = h('button', 'dm-row');
      row.append(h('b', '', f));
      row.onclick = () => void this.showThread(f);
      list.append(row);
    }
    if (list.childElementCount === 0) list.append(h('p', 'empty', t('dmEmpty')));
    this.panel.replaceChildren(
      this.header(t('messages')),
      list,
      h('p', 'dm-warning', t('dmWarning')),
    );
    this.panel.hidden = false;
  }

  private async showThread(name: string): Promise<void> {
    const r = await call<{ name: string; messages: Msg[]; error?: string }>(
      `/api/dms/${encodeURIComponent(name)}`,
    );
    if (!r.ok) return;
    this.openWith = r.data.name;
    void call(`/api/dms/${encodeURIComponent(r.data.name)}/read`, {}).then(() =>
      this.refreshUnread(),
    );
    const log = h('div', 'dm-log');
    for (const m of r.data.messages) {
      const b = h('div', m.fromMe ? 'dm-msg me' : 'dm-msg', m.body);
      b.title = new Date(m.at).toLocaleString();
      log.append(b);
    }
    if (r.data.messages.length === 0) log.append(h('p', 'empty', t('dmSayHi')));
    const input = h('textarea', 'dm-input');
    input.maxLength = 500;
    input.rows = 2;
    input.placeholder = t('dmPlaceholder');
    const status = h('span', 'muted dm-status');
    const send = h('button', 'primary small', t('send'));
    const doSend = async (): Promise<void> => {
      const body = input.value.trim();
      if (!body) return;
      send.disabled = true;
      const res = await call<{ error?: string }>(`/api/dms/${encodeURIComponent(r.data.name)}`, {
        body,
      });
      send.disabled = false;
      if (!res.ok) {
        status.textContent = t(`dmErr_${res.data.error ?? 'empty'}` as Parameters<typeof t>[0]);
        return;
      }
      input.value = '';
      await this.showThread(r.data.name);
    };
    send.onclick = () => void doSend();
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void doSend();
      }
    };
    const block = h('button', 'link danger-link', t('block'));
    block.onclick = async () => {
      if (!window.confirm(t('blockConfirm', { name: r.data.name }))) return;
      await call('/api/block', { name: r.data.name });
      void this.showList();
    };
    const report = h('button', 'link', t('report'));
    report.onclick = async () => {
      const reason = window.prompt(t('reportPrompt', { name: r.data.name }));
      if (!reason) return;
      const last = [...r.data.messages].reverse().find((m) => !m.fromMe);
      const res = await call('/api/report', { name: r.data.name, reason, messageId: last?.id });
      status.textContent = res.ok ? t('reportSent') : t('reportFailed');
    };
    const tools = h('div', 'dm-tools');
    tools.append(report, block);
    const compose = h('div', 'dm-compose');
    compose.append(input, send);
    this.panel.replaceChildren(
      this.header(r.data.name, () => void this.showList()),
      tools,
      log,
      h('p', 'dm-warning', t('dmWarning')),
      compose,
      status,
    );
    this.panel.hidden = false;
    log.scrollTop = log.scrollHeight;
    input.focus();
    if (this.pollTimer === null) {
      this.pollTimer = window.setInterval(() => {
        if (this.openWith && document.activeElement !== input) void this.showThread(this.openWith);
      }, 8000);
    }
  }
}
