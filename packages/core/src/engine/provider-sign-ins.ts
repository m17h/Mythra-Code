// Signing in behind the provider port (U2): the user's own sign-in and an extra account alike. The
// adapter knows the provider's login; this gives it the environment that account's sessions run in
// (`withHome`: main's is left exactly as it is, so no folder variable is set that the user didn't
// set), and judges a finished one by detecting the account again.
import { homedir } from "node:os";
import { type AuthSource, MAIN_ACCOUNT, type ProviderId, type SignInRun } from "@mythra/protocol";
import {
  type DetectContext,
  type DetectResult,
  type ProviderAdapter,
  ProviderError,
} from "@mythra/provider-kit";
import type { ProviderSignInsPort, SignedIn } from "./ports.ts";

/** What a detection says about a sign-in. */
interface Detected {
  status: DetectResult["status"];
  auth?: AuthSource | undefined;
  email?: string | undefined;
  error?: string | undefined;
}

export interface SignInHost {
  adapter(provider: ProviderId): ProviderAdapter | undefined;
  /** The account is one of the provider's: the user's own, or an extra one that still exists. */
  has(provider: ProviderId, account: string): boolean;
  context(provider: ProviderId, account: string): DetectContext;
  /** Brings an extra account's folder up to date. Null for the user's own: it has none of Mythra's. */
  folder(provider: ProviderId, account: string): string | null;
  /** Resolves once no update replaces the provider's program. */
  free(provider: ProviderId): Promise<void>;
  /** Detects the account again, as every refresh does. */
  detect(provider: ProviderId, account: string): Promise<void>;
  /** The account's last detection. */
  detected(provider: ProviderId, account: string): Detected | null;
  /** The runs of the provider changed. */
  changed(provider: ProviderId): void;
}

/** A sign-in is the same one while its fingerprint is: what a failed detection says is nothing. */
const fingerprint = (d: Detected | null) =>
  d?.status === "ready" && d.auth ? d.auth.fingerprint : null;

export class ProviderSignIns implements ProviderSignInsPort {
  readonly #host: SignInHost;
  readonly #runs = new Map<ProviderId, readonly SignInRun[]>();

  constructor(host: SignInHost) {
    this.#host = host;
  }

  /** `ProviderInfo.signIns`, when there are any. */
  runsOf(provider: ProviderId): { signIns?: SignInRun[] } {
    const runs = this.#runs.get(provider);
    return runs?.length ? { signIns: [...runs] } : {};
  }

  supports(provider: ProviderId, account: string): boolean {
    return !!this.#host.adapter(provider)?.signIn && this.#host.has(provider, account);
  }

  async prepare(provider: ProviderId, account: string) {
    const support = this.#host.adapter(provider)?.signIn;
    if (!support) throw new ProviderError("unsupported", "Mythra can't sign this provider in.");
    await this.#host.free(provider);
    const cwd = this.#host.folder(provider, account) ?? homedir();
    return { signIn: await support.prepare(this.#context(provider, account)), cwd };
  }

  async renewed(provider: ProviderId, account: string): Promise<void> {
    await this.#host.adapter(provider)?.signIn?.renewed?.(this.#context(provider, account));
  }

  async check(provider: ProviderId, account: string): Promise<SignedIn> {
    await this.#host.detect(provider, account);
    let d = this.#host.detected(provider, account);
    // While a key pays, detection is about the key: the sign-in is asked about by itself.
    if (this.#host.context(provider, account).billing === "apiKey") {
      d = await this.#asSignIn(provider, account);
    }
    const ready = d?.status === "ready";
    const who = d?.email ?? d?.auth?.label;
    return {
      ready,
      fingerprint: fingerprint(d),
      ...(ready && who ? { who } : {}),
      ...(!ready && d?.error ? { problem: d.error } : {}),
    };
  }

  current(provider: ProviderId, account: string): string | null {
    return fingerprint(this.#host.detected(provider, account));
  }

  show(provider: ProviderId, runs: readonly SignInRun[]): void {
    this.#runs.set(provider, runs);
    this.#host.changed(provider);
  }

  /** Always the subscription's: a sign-in never touches who pays. */
  #context(provider: ProviderId, account = MAIN_ACCOUNT): DetectContext {
    return { ...this.#host.context(provider, account), billing: "subscription" };
  }

  async #asSignIn(provider: ProviderId, account: string): Promise<Detected | null> {
    try {
      return (await this.#host.adapter(provider)?.detect(this.#context(provider, account))) ?? null;
    } catch (err) {
      return { status: "error", error: err instanceof Error ? err.message : String(err) };
    }
  }
}
