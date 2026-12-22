// Who pays for a provider that offers the choice (M3.32, decisions/0011): the user's own sign-in, as
// before, or an API key Mythra keeps in the OS keychain. The choice is a setting
// (`settings.providers.<id>.billing`) and applies to sessions opened after it; a running turn keeps
// the billing it started with. Choosing the key before one is saved asks for it first (the row opens
// on the key's field) and switches only once the engine has it. Going back to the sign-in is one
// click. Everything here comes from `billingOptions` and `apiKey`, never from which provider it is.
import type { EntityOf } from "@mythra/client";
import type { BillingChoice } from "@mythra/protocol";
import { useState } from "react";
import { Segmented } from "../ui/Field.tsx";
import { type Settings, useSettingsWrite } from "./data.ts";

type Provider = EntityOf<"provider">;

const OPTIONS = [
  { value: "subscription", label: "Sign-in" },
  { value: "apiKey", label: "API key" },
] as const;

/** A value a newer engine may add reads as the default, the sign-in. */
const asChoice = (v: string | undefined): BillingChoice =>
  v === "apiKey" ? "apiKey" : "subscription";

/** The choice and its writes; null for a provider that doesn't offer one. */
export function useBilling(provider: Provider, settings: Settings | null, onAsk: () => void) {
  const w = useSettingsWrite<BillingChoice>(settings);
  // "API key" picked while no key is saved: the key form asks for one before anything changes.
  const [asking, setAsking] = useState(false);
  const options = provider.billingOptions;
  if (!options || provider.id === "unknown") return null;
  const id = provider.id;
  // The setting once it's loaded; until then, what the last detection ran with.
  const chosen = w.shown(asChoice(settings ? settings.providers[id]?.billing : options.selected));
  const value: BillingChoice = asking ? "apiKey" : chosen;
  const write = (next: BillingChoice) =>
    void w.write(next, { providers: { [id]: { billing: next } } });

  return {
    value,
    asking,
    error: w.error,
    disabled: w.disabled,
    choose(next: BillingChoice) {
      if (next === value) return;
      if (next === "apiKey" && provider.apiKey?.saved !== true) {
        setAsking(true);
        onAsk();
        return;
      }
      setAsking(false);
      if (next !== chosen) write(next);
    },
    /** The engine took the key that was asked for: switch to it. */
    saved() {
      setAsking(false);
      write("apiKey");
    },
    cancel: () => setAsking(false),
  };
}

export function WhoPays({
  name,
  billing,
}: {
  name: string;
  billing: NonNullable<ReturnType<typeof useBilling>>;
}) {
  return (
    <div data-tip="Who pays for new sessions. A running turn keeps the billing it started with.">
      <Segmented
        label={`Who pays for ${name}`}
        options={OPTIONS}
        value={billing.value}
        disabled={billing.disabled}
        onChange={billing.choose}
      />
    </div>
  );
}
