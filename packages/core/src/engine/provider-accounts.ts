// Extra sign-ins behind the provider port (M3.38, decisions/0013). An extra account is the
// provider's own sign-in in `<accountsRoot>/<provider>/<id>`, a folder only Mythra uses. The user's
// own sign-in (`main`) runs as it always did, from their folder, and Mythra never changes it. Which
// accounts exist and what they're called is Settings' (`settings.providers.<id>.accounts`); this
// keeps the folders, the detections and the sessions open on each.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AccountRecord,
  MAIN_ACCOUNT,
  type ProviderAccount,
  type ProviderId,
  type Settings,
} from "@mythra/protocol";
import {
  type AccountSupport,
  type DetectResult,
  type ProviderSession,
  removeAccountFolder,
} from "@mythra/provider-kit";

export const MAIN_ACCOUNT_NAME = "Main";

export interface AccountList {
  accounts: AccountRecord[];
  mainName?: string;
  defaultAccount?: string;
}
export type AccountLists = Partial<Record<ProviderId, AccountList>>;

/** What Settings says about each provider's accounts. */
export function accountLists(settings: Settings): AccountLists {
  const out: AccountLists = {};
  for (const [id, p] of Object.entries(settings.providers)) {
    if (!p) continue;
    out[id as ProviderId] = {
      accounts: p.accounts ?? [],
      ...(p.mainAccountName ? { mainName: p.mainAccountName } : {}),
      ...(p.defaultAccount ? { defaultAccount: p.defaultAccount } : {}),
    };
  }
  return out;
}

const RETRY_MS = [250, 500, 1_000, 2_000, 4_000, 8_000];

export class ProviderAccounts {
  #lists: AccountLists = {};
  readonly #root: string | null;
  /** Sessions open on each extra account (`<provider>\n<id>`), so a removal can close them. */
  readonly #live = new Map<string, Set<ProviderSession>>();

  constructor(root: string | null) {
    this.#root = root ? resolve(root) : null;
  }

  set(lists: AccountLists): void {
    this.#lists = lists;
  }

  records(provider: ProviderId): AccountRecord[] {
    return this.#root ? (this.#lists[provider]?.accounts ?? []) : [];
  }

  has(provider: ProviderId, id: string): boolean {
    return id === MAIN_ACCOUNT || this.records(provider).some((a) => a.id === id);
  }

  /** The account new threads use: Settings' choice while it names one that exists, else main. */
  defaultOf(provider: ProviderId): string {
    const d = this.#lists[provider]?.defaultAccount;
    return d && this.has(provider, d) ? d : MAIN_ACCOUNT;
  }

  nameOf(provider: ProviderId, id: string): string {
    if (id === MAIN_ACCOUNT) return this.#lists[provider]?.mainName ?? MAIN_ACCOUNT_NAME;
    return this.records(provider).find((a) => a.id === id)?.name ?? id;
  }

  /** An extra account's folder, whether or not Settings still lists it. */
  folder(provider: ProviderId, id: string): string | null {
    if (!this.#root || id === MAIN_ACCOUNT || !/^[a-z0-9]{1,32}$/.test(id)) return null;
    return join(this.#root, provider, id);
  }

  /** Where an account's sign-in lives. Null: no such account. */
  home(provider: ProviderId, support: AccountSupport, id: string): string | null {
    if (id === MAIN_ACCOUNT) return support.mainHome(process.env, homedir());
    return this.has(provider, id) ? this.folder(provider, id) : null;
  }

  /** The account a pushed report came from, by its folder; main when it names none or another. */
  ofHome(provider: ProviderId, home: string | undefined): string {
    if (!home) return MAIN_ACCOUNT;
    const wanted = resolve(home).toLowerCase();
    const hit = this.records(provider).find(
      (a) => resolve(this.folder(provider, a.id) ?? "").toLowerCase() === wanted,
    );
    return hit?.id ?? MAIN_ACCOUNT;
  }

  /** The entry Settings and the composer show for an account, from its last detection. */
  entry(provider: ProviderId, id: string, d: DetectResult): ProviderAccount {
    return {
      id,
      name: this.nameOf(provider, id),
      main: id === MAIN_ACCOUNT,
      default: this.defaultOf(provider) === id,
      status: d.status,
      auth: d.auth ?? { billing: "unknown", label: "Not signed in", fingerprint: "" },
      ...(d.email ? { email: d.email } : {}),
      ...(d.error ? { error: d.error } : {}),
    };
  }

  /** Counts a session open on an extra account until it exits or closes. */
  track(provider: ProviderId, id: string, session: ProviderSession): () => void {
    if (id === MAIN_ACCOUNT) return () => {};
    const key = `${provider}\n${id}`;
    const set = this.#live.get(key) ?? new Set();
    set.add(session);
    this.#live.set(key, set);
    return () => set.delete(session);
  }

  /**
   * Deletes an extra account's folder, and nothing else (`removeAccountFolder`): its idle sessions
   * close first, and a folder a process still holds is tried again for a while.
   */
  async remove(provider: ProviderId, id: string, support: AccountSupport | undefined) {
    const dir = this.folder(provider, id);
    if (!dir || !this.#root) return;
    const live = this.#live.get(`${provider}\n${id}`);
    await Promise.all([...(live ?? [])].map((s) => s.close().catch(() => {})));
    this.#live.delete(`${provider}\n${id}`);
    await support?.release?.(dir).catch(() => {});
    await retry(() => removeAccountFolder(this.#root as string, dir));
  }

  /** Folders under the accounts folder that no account names: left by a removal that failed. */
  orphans(provider: ProviderId): string[] {
    if (!this.#root) return [];
    const known = new Set(this.records(provider).map((a) => a.id));
    try {
      return readdirSync(join(this.#root, provider), { withFileTypes: true })
        .filter((e) => e.isDirectory() && !known.has(e.name) && /^[a-z0-9]{1,32}$/.test(e.name))
        .map((e) => e.name);
    } catch {
      return [];
    }
  }
}

async function retry(fn: () => void): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      fn();
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const busy = code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY";
      const wait = RETRY_MS[i];
      if (!busy || wait === undefined) throw err;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
