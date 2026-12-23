// Agents: what's on this computer, ready or not. The rows are Settings › Providers' own, so whatever
// gets a provider going there does it here. Mythra never signs anyone in or out by itself.
import type { EntityOf } from "@mythra/client";
import { useEffect, useRef, useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useProviders } from "../data/hooks.ts";
import { errorText } from "../drawer/data.ts";
import { openGuide } from "../frame/guide.ts";
import { byText } from "../locale.ts";
import { useEngineSettings } from "../settings/data.ts";
import { Folds } from "../settings/Fold.tsx";
import { ProviderRow } from "../settings/ProviderRow.tsx";
import { Group, Problem, Row } from "../settings/parts.tsx";
import { useRefresh } from "../settings/useRefresh.ts";
import { Button } from "../ui/Button.tsx";
import { useFlow } from "./flow.ts";
import styles from "./Onboarding.module.css";
import { Actions, Head } from "./parts.tsx";

/** "Claude Code", "Claude Code and Codex", "Claude Code, Codex and Cursor". */
function names(list: readonly EntityOf<"provider">[]): string {
  const all = list.map(providerName);
  return all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

export function AgentsStep({ current }: { current: boolean }) {
  const { next } = useFlow();
  const { status, providers } = useProviders();
  const { settings } = useEngineSettings();
  const check = useRefresh();
  const [guideProblem, setGuideProblem] = useState<string>();
  const list = [...providers.values()].sort((a, b) => byText(String(a.id), String(b.id)));
  const ready = list.filter((p) => p.status === "ready");
  const looking = status?.phase !== "error" && !list.length;

  // Installing and signing in happen in another window: coming back looks again, while there's none.
  const again = useRef<() => void>(() => {});
  again.current = () => {
    if (current && check.allowed && !looking && !ready.length) check.run();
  };
  useEffect(() => {
    const onFocus = () => again.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  return (
    <div className={styles.inner}>
      {looking ? (
        <Head
          title="Looking for your agents…"
          lead="Mythra works with the ones on this computer."
        />
      ) : ready.length ? (
        <Head
          title={`${names(ready)} ${ready.length === 1 ? "is" : "are"} ready`}
          lead="They run with the sign-in and plan you already have. Add another now, or whenever you like."
        />
      ) : (
        <Head
          title="Connect your first agent"
          lead="Mythra runs the coding agents on your computer, with the sign-in and plan you already have. You need one to begin."
        />
      )}
      <Folds>
        <Group>
          {list.map((p) => (
            <ProviderRow key={p.id} provider={p} settings={settings} />
          ))}
          {!list.length && (
            <Row title={looking ? "Looking for providers…" : "Couldn't load the providers"} />
          )}
        </Group>
        <Problem>{check.error ?? guideProblem}</Problem>
        {!looking && (
          <div className={styles.under} data-flip="">
            {!ready.length && (
              <Button
                icon="book"
                onClick={() => {
                  setGuideProblem(undefined);
                  openGuide("providers").catch((err) => setGuideProblem(errorText(err)));
                }}
              >
                How to set one up
              </Button>
            )}
            <Button
              variant="ghost"
              icon="restart"
              busy={check.busy}
              disabled={!check.allowed}
              onClick={check.run}
            >
              Check all again
            </Button>
          </div>
        )}
      </Folds>
      <Actions
        current={current}
        note={looking || ready.length ? undefined : "Connect one agent to go on"}
      >
        <Button variant="key" size="lg" data-primary="" disabled={!ready.length} onClick={next}>
          Continue
        </Button>
      </Actions>
    </div>
  );
}
