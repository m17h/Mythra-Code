// The provider the message box on New thread would start on, for the sidebar's Usage row, which follows
// it (decisions/0025). It's what the composer itself resolved (useNewBinding), so the row never works out a
// default of its own.
import { useLayoutEffect } from "react";
import { newValue } from "../data/value.ts";
import { accountOf } from "./accounts.ts";
import type { NewBinding } from "./NewBinding.tsx";

export interface Composing {
  readonly provider: string;
  readonly account: string;
  readonly billing: string;
}

/** Undefined without that box on screen; null while the engine hasn't said what it starts with. */
export const composing = newValue<Composing | null | undefined>(undefined);

/** The composer on New thread says what it's set to, for as long as it's there. */
export function useSayComposing({ provider, account, waiting }: NewBinding) {
  const known = waiting === null ? provider : undefined;
  const on = accountOf(known, account);
  const id = known && String(known.id);
  const billing = on.account?.auth.billing ?? known?.auth.billing;
  useLayoutEffect(() => {
    composing.set(id && billing ? { provider: id, account: on.id, billing } : null);
  }, [id, on.id, billing]);
  useLayoutEffect(() => () => composing.set(undefined), []);
}
