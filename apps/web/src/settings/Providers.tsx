// Settings › Providers (screens.md › Settings; decisions/0017, 8): a page to scan. Every provider the
// engine reports (`providers` topic) is one row that says whether it's ready and offers the one thing
// that fixes it (ProviderRow.tsx); its key, accounts and version open under it. Below are the
// spending limits, while a provider is billed to a key (M3.36), and the dictation key, as rows of the
// same kind.
import { useProviders } from "../data/hooks.ts";
import { byText } from "../locale.ts";
import { Button } from "../ui/Button.tsx";
import { useEngineSettings } from "./data.ts";
import { Folds } from "./Fold.tsx";
import { ProviderRow } from "./ProviderRow.tsx";
import { Group, Problem, Row, SectionHead } from "./parts.tsx";
import { SpendingLimits } from "./SpendingLimits.tsx";
import { useRefresh } from "./useRefresh.ts";
import { VoiceKey } from "./VoiceKey.tsx";

export function Providers() {
  const { status, providers } = useProviders();
  const { settings } = useEngineSettings();
  const all = useRefresh();
  const list = [...providers.values()].sort((a, b) => byText(String(a.id), String(b.id)));
  return (
    <Folds>
      <SectionHead
        title="Providers"
        sub="The agents Mythra runs."
        end={
          <Button
            variant="ghost"
            icon="restart"
            busy={all.busy}
            disabled={!all.allowed}
            onClick={all.run}
          >
            Check all
          </Button>
        }
      />
      <Problem>{all.error}</Problem>
      <Group>
        {list.map((p) => (
          <ProviderRow key={p.id} provider={p} settings={settings} />
        ))}
        {!list.length && (
          <Row
            title={
              status?.phase === "error" ? "Couldn't load the providers" : "Looking for providers…"
            }
          />
        )}
      </Group>
      <div data-flip="">
        <Group>
          <SpendingLimits providers={list} rev={settings?.rev} />
          <VoiceKey />
        </Group>
      </div>
    </Folds>
  );
}
