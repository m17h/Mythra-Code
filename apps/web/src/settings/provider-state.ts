// What the engine says about a provider, as Settings › Providers shows it: a word for its state, what
// that means for the user, and the one thing that fixes it. Read from what the engine reports
// (status, key, billing, accounts), never from which provider it is, and never a guess from a timer.
import type { EntityOf } from "@mythra/client";
import { MAIN } from "../composer/accounts.ts";

type Provider = EntityOf<"provider">;

export interface ProviderState {
  tone: "ok" | "todo" | "bad";
  /** The state in a word or two: "Ready", "Needs sign-in". */
  word: string;
  /** Beside the word: who pays, or why it isn't ready. */
  detail: string;
  /** What gets it working again; absent: nothing to do. */
  fix?: "addKey" | "replaceKey" | "check" | { signIn: string /* the account */ };
}

export function providerState(p: Provider): ProviderState {
  const key = p.apiKey;
  // The provider refused the key it bills: the user has to replace it.
  if (p.status !== "ready" && key?.rejected) {
    return {
      tone: "bad",
      word: "Key rejected",
      detail: `Replace your ${key.label}`,
      fix: "replaceKey",
    };
  }
  switch (p.status) {
    case "ready":
      return ready(p);
    // Not a fault: a step that's the user's to take.
    case "needsSetup":
      return key
        ? { tone: "todo", word: "Needs a key", detail: `Add your ${key.label}`, fix: "addKey" }
        : { tone: "todo", word: "Needs setting up", detail: "Set it up, then check", fix: "check" };
    case "notInstalled":
      return {
        tone: "todo",
        word: "Not installed",
        detail: "Install it, then check again",
        fix: "check",
      };
    case "tooOld":
      return {
        tone: "bad",
        word: "Update needed",
        detail: `${p.version ?? "Its version"} is too old. Update to ${p.minVersion} or later`,
        fix: "check",
      };
    case "signedOut":
      return p.capabilities.signIn
        ? { tone: "bad", word: "Needs sign-in", detail: "Signed out", fix: { signIn: MAIN } }
        : { tone: "bad", word: "Needs sign-in", detail: "Sign in, then check again", fix: "check" };
    case "billingAmbiguous":
      return {
        tone: "bad",
        word: "Check its sign-in",
        detail: "Can't tell which account it would bill",
        fix: "check",
      };
    default:
      return {
        tone: "bad",
        word: "Not working",
        detail: p.error || "It didn't say why",
        fix: "check",
      };
  }
}

function ready(p: Provider): ProviderState {
  const label = p.apiKey?.label ?? "API key";
  if (p.billingOptions?.selected === "apiKey") {
    return { tone: "ok", word: "Ready", detail: `Billed to your ${label}` };
  }
  // A provider on a key Mythra keeps isn't signed in to anything: it has its key.
  if (p.apiKey && !p.billingOptions) return { tone: "ok", word: "Ready", detail: label };
  // With several sign-ins, new threads use the default one, so that's the one to show.
  const many = (p.accounts?.length ?? 0) > 1;
  const used = many ? p.accounts?.find((a) => a.default) : undefined;
  if (!used) return { tone: "ok", word: "Ready", detail: p.auth.label || "Unknown account" };
  if (used.status === "ready") {
    return {
      tone: "ok",
      word: "Ready",
      detail: [used.auth.label, used.name].filter(Boolean).join(" · "),
    };
  }
  const detail = `New threads use ${used.name}`;
  return used.status === "signedOut" && p.capabilities.signIn
    ? { tone: "todo", word: "Needs sign-in", detail, fix: { signIn: used.id } }
    : { tone: "bad", word: "Not working", detail: used.error || detail, fix: "check" };
}
