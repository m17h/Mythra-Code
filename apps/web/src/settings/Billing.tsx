// Who pays for a provider that offers the choice (M3.32, decisions/0011): the user's own sign-in, as
// before, or an API key Mythra keeps in the OS keychain. The choice is a setting
// (`settings.providers.<id>.billing`) and applies to sessions opened after it; a running turn keeps
// the billing it started with. Choosing the key before one is saved asks for it first and switches
// only once the engine has it. Going back to the sign-in is one click. Everything here comes from
// `billingOptions` and `apiKey`, never from which provider it is.
import type { EntityOf } from "@mythra/client";
import type { BillingChoice, SettingsPatch } from "@mythra/protocol";
import { useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { Segmented } from "../ui/Field.tsx";
import { type Settings, useSettingsWrite } from "./data.ts";
import { ProviderKey } from "./ProviderKey.tsx";
import { Problem, Row } from "./parts.tsx";

type Provider = EntityOf<"provider">;

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** A value a newer engine may add reads as the default, the sign-in. */
const asChoice = (v: string | undefined): BillingChoice =>
  v === "apiKey" ? "apiKey" : "subscription";

export function Billing({ provider, settings }: { provider: Provider; settings: Settings | null }) {
  const w = useSettingsWrite<BillingChoice>(settings);
  // "API key" picked while no key is saved: the key form asks for one before anything changes.
  const [asking, setAsking] = useState(false);
  const options = provider.billingOptions;
  if (!options || provider.id === "unknown") return null;
  const id = provider.id;
  const name = providerName(provider);
  const saved = provider.apiKey?.saved === true;
  // The setting once it's loaded; until then, what the last detection ran with.
  const chosen = w.shown(asChoice(settings ? settings.providers[id]?.billing : options.selected));
  const value: BillingChoice = asking ? "apiKey" : chosen;
  const signIn = lower(options.signInLabel);

  function write(next: BillingChoice) {
    const patch: SettingsPatch = { providers: { [id]: { billing: next } } };
    void w.write(next, patch);
  }

  function choose(next: BillingChoice) {
    if (next === value) return;
    if (next === "apiKey" && !saved) {
      setAsking(true);
      return;
    }
    setAsking(false);
    if (next !== chosen) write(next);
  }

  const asked = asking
    ? {
        onSaved: () => {
          setAsking(false);
          write("apiKey");
        },
        onCancel: () => setAsking(false),
      }
    : {};
  return (
    <>
      <Row
        title="Who pays"
        desc={
          <>
            {value === "apiKey"
              ? "New sessions are billed to your API key by the token. Cost estimates and spending limits apply."
              : `New sessions use ${signIn} and its plan.`}{" "}
            A running turn keeps the billing it started with.
            <Problem>{w.error}</Problem>
          </>
        }
      >
        <Segmented
          label={`Who pays for ${name}`}
          options={[
            { value: "subscription", label: options.signInLabel },
            { value: "apiKey", label: "API key" },
          ]}
          value={value}
          disabled={w.disabled}
          onChange={choose}
        />
      </Row>
      {provider.apiKey && (value === "apiKey" || saved) && (
        <ProviderKey
          provider={provider}
          idle={value === "subscription" ? `Not in use while ${name} uses ${signIn}.` : undefined}
          {...asked}
        />
      )}
    </>
  );
}
