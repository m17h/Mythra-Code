// Settings › Providers › accounts (M3.38, decisions/0013). A provider whose info lists `accounts`
// can run more than one sign-in. The user's own is always first, and never signed out from here. Each
// has its sign-in button beside it (signin/), signed in or not. An extra account is added here, and
// can be renamed, made the default for new threads, or removed, which deletes its folder and nothing
// else. Who pays (Billing.tsx) stays one choice per provider.
// Nothing here moves a thread: that's the user's click in the thread.
import type { EntityOf } from "@mythra/client";
import type { CommandName } from "@mythra/protocol";
import { type FormEvent, useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { begin, useSignIn } from "../signin/signin.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextField } from "../ui/Field.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { callFailure } from "./data.ts";
import foldStyles from "./Fold.module.css";
import { Help, Line } from "./Fold.tsx";
import { Problem, StatusLine } from "./parts.tsx";
import styles from "./Settings.module.css";

type Provider = EntityOf<"provider">;
export type Account = NonNullable<Provider["accounts"]>[number];

type SignedIn = Pick<Account, "status" | "auth" | "error"> & { email?: string | undefined };

/** A sign-in's state, in words: who it's signed in as and on which plan, or the step that's left. */
export function signInState(
  a: SignedIn,
  main: boolean,
): { ok: boolean; todo?: boolean; text: string } {
  if (a.status === "ready") {
    const plan = a.auth.billing === "subscription" && a.email ? a.auth.label : "";
    const who = a.email ?? a.auth.label;
    return { ok: true, text: [who || "Signed in", plan].filter(Boolean).join(" · ") };
  }
  if (a.status === "signedOut") {
    return main
      ? { ok: false, text: "Signed out" }
      : { ok: false, todo: true, text: "Not signed in yet" };
  }
  return { ok: false, text: a.error || "Unavailable" };
}

/** In plain sight on every sign-in: the way in, or back in when it only looks fine. */
export function SignInAgain({
  provider,
  accountId,
  ready,
}: {
  provider: Provider;
  accountId: string;
  ready: boolean;
}) {
  const { offered, allowed, signIn } = useSignIn(provider);
  if (!offered) return null;
  return (
    <Button size="sm" disabled={!allowed} onClick={() => signIn(accountId)}>
      {ready ? "Sign in again…" : "Sign in"}
    </Button>
  );
}

/** An earlier account signed in as the same person: the two share one plan. */
function sameSignIn(before: readonly Account[], a: Account): Account | undefined {
  const who = a.email?.trim().toLowerCase();
  if (!who) return undefined;
  return before.find((b) => b.status === "ready" && b.email?.trim().toLowerCase() === who);
}

type Dialogs =
  { kind: "add" } | { kind: "rename"; account: Account } | { kind: "remove"; account: Account };

/** One call per gesture, its refusal in words. */
function useAccountCall() {
  const client = useClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run(method: CommandName, args: Record<string, unknown>) {
    if (busy) return undefined;
    setBusy(true);
    setError(undefined);
    try {
      const r = (await client.call(method as never, args as never)) as { result?: unknown };
      return (r?.result ?? {}) as Record<string, unknown>;
    } catch (err) {
      setError(callFailure(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error, clear: () => setError(undefined) };
}

export function Accounts({ provider }: { provider: Provider }) {
  const canWrite = useCanCall("accounts.add");
  const client = useClient();
  const call = useAccountCall();
  const [open, setOpen] = useState<Dialogs | null>(null);
  const [name, setName] = useState("");
  const accounts = provider.accounts;
  if (!accounts || provider.id === "unknown") return null;
  const id = provider.id;
  const title = providerName(provider);
  const keyPays = provider.billingOptions?.selected === "apiKey";
  const close = () => {
    setOpen(null);
    call.clear();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next = name.trim();
    if (!next || !open) return;
    if (open.kind === "add") {
      const r = await call.run("accounts.add", { provider: id, name: next });
      if (typeof r?.accountId !== "string") return;
      close();
      begin(client, id, r.accountId);
    } else if (open.kind === "rename") {
      const r = await call.run("accounts.rename", {
        provider: id,
        accountId: open.account.id,
        name: next,
      });
      if (r) close();
    }
  }

  async function remove(account: Account) {
    const r = await call.run("accounts.remove", { provider: id, accountId: account.id });
    if (r) close();
  }

  async function makeDefault(account: Account) {
    await call.run("accounts.setDefault", { provider: id, accountId: account.id });
  }

  const naming = open?.kind === "add" || open?.kind === "rename";
  return (
    <>
      <Line
        label="Accounts"
        tone="head"
        help={
          keyPays
            ? `Your API key pays for ${title} now, whichever account a thread is on.`
            : "New threads start on the default account. A thread stays on its account; when a plan limit stops it, you can continue on another."
        }
        end={
          <Button
            size="sm"
            variant="ghost"
            icon="plus"
            disabled={!canWrite}
            onClick={() => {
              setName("");
              setOpen({ kind: "add" });
            }}
          >
            Add account
          </Button>
        }
      >
        {keyPays && "Your API key pays for all of them"}
        {!open && <Problem>{call.error}</Problem>}
      </Line>
      {accounts.map((a, i) => {
        const state = signInState(a, a.main);
        const twin = a.status === "ready" ? sameSignIn(accounts.slice(0, i), a) : undefined;
        return (
          <Line
            key={a.id}
            label={
              <>
                <span>{a.name}</span>
                {a.default && accounts.length > 1 && <span className={styles.tag}>Default</span>}
              </>
            }
            end={
              <>
                <SignInAgain provider={provider} accountId={a.id} ready={a.status === "ready"} />
                <Menu
                  label={`${a.name} actions`}
                  align="end"
                  trigger={(p) => (
                    <IconButton
                      {...p}
                      size="sm"
                      icon="more"
                      label={`${a.name} actions`}
                      tip="More"
                    />
                  )}
                >
                  <MenuItem
                    icon="check"
                    disabled={a.default || !canWrite}
                    onSelect={() => void makeDefault(a)}
                  >
                    Use for new threads
                  </MenuItem>
                  <MenuItem
                    icon="pencil"
                    disabled={!canWrite}
                    onSelect={() => {
                      setName(a.name);
                      setOpen({ kind: "rename", account: a });
                    }}
                  >
                    Rename…
                  </MenuItem>
                  {!a.main && (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        icon="x"
                        negative
                        disabled={!canWrite}
                        onSelect={() => setOpen({ kind: "remove", account: a })}
                      >
                        Remove…
                      </MenuItem>
                    </>
                  )}
                </Menu>
              </>
            }
          >
            <span className={foldStyles.said}>
              <StatusLine ok={state.ok} todo={state.todo}>
                {state.text}
              </StatusLine>
              {a.main && (
                <Help text="Your own sign-in, the one its own app uses too. Mythra never signs it out, and signs in again only when you press the button." />
              )}
            </span>
            {twin && (
              <div className={styles.muted}>
                The same sign-in as {twin.name}, so it adds no room of its own.
              </div>
            )}
          </Line>
        );
      })}
      <Dialog
        open={naming}
        onClose={close}
        title={
          open?.kind === "rename" ? `Rename ${open.account.name}` : `Add another ${title} account`
        }
        description={
          open?.kind === "add"
            ? `It signs in with ${title}'s own page in a folder only Mythra uses. Your own sign-in stays as it is, and your settings and skills are shared with it.`
            : undefined
        }
        actions={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="key"
              type="submit"
              form="account-name"
              busy={call.busy}
              disabled={!canWrite || !name.trim()}
            >
              {open?.kind === "rename" ? "Rename" : "Add and sign in"}
            </Button>
          </>
        }
      >
        <form id="account-name" onSubmit={(e) => void submit(e)}>
          <TextField
            data-autofocus=""
            label="Name"
            placeholder="Work"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            error={call.error}
          />
        </form>
      </Dialog>
      <Dialog
        alert
        open={open?.kind === "remove"}
        onClose={close}
        title={open?.kind === "remove" ? `Remove ${open.account.name}?` : "Remove account?"}
        description={
          <>
            Mythra signs this account out and deletes its folder. Threads on it stay, and can
            continue on another account. Your own sign-in and its files aren't touched.
            <Problem>{call.error}</Problem>
          </>
        }
        actions={
          <>
            <Button data-autofocus="" onClick={close}>
              Keep it
            </Button>
            <Button
              negative
              busy={call.busy}
              disabled={!canWrite}
              onClick={() => open?.kind === "remove" && void remove(open.account)}
            >
              Remove account
            </Button>
          </>
        }
      />
    </>
  );
}
