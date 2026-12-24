// Settings › Agent Relay: what the engine's Relay feature found on this computer (`relay` topic) —
// whether Relay is set up, its library folder, what each agent gets — read-only, plus Sync now
// (`relay.syncNow`, which runs Relay's own helper and then re-reads the status). The engine watches
// Relay's files, so the status updates by itself. Without Relay on this computer, the page says what
// it is instead (relay/AboutRelay.tsx).
import type { ProviderId } from "@mythra/protocol";
import { useState } from "react";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { clock, shortDay } from "../locale.ts";
import { Button } from "../ui/Button.tsx";
import { callFailure, type RelayStatus, useRelay } from "./data.ts";
import { Group, Problem, Row, SectionHead, StatusLine } from "./parts.tsx";
import { AboutRelay, NotInstalled } from "./relay/AboutRelay.tsx";
import relayIcon from "./relay/icon.svg";
import styles from "./Settings.module.css";

type RelayAgent = NonNullable<RelayStatus["agents"][ProviderId]>;

function syncedWhen(at: string, now = new Date()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return d.toDateString() === now.toDateString()
    ? `synced ${clock(d)}`
    : `synced ${shortDay(d)}, ${clock(d)}`;
}

/**
 * Nothing of Relay's is here. Settings that can't be read, or its helper skill without settings, are
 * a Relay with a problem: the page has to show that, not offer the download.
 */
const notInstalled = (s: RelayStatus) => !s.configured && !s.helperPresent && s.errors.length === 0;

function syncLine(status: RelayStatus): { ok: boolean; text: string } {
  if (!status.configured) return { ok: false, text: "Not set up on this computer" };
  if (status.errors.length) return { ok: false, text: "Set up, with problems (below)" };
  const when = status.lastSync ? ` · ${syncedWhen(status.lastSync.at)}` : " · not synced yet";
  return { ok: true, text: `Set up${when}` };
}

function SyncNow({ status }: { status: RelayStatus }) {
  const client = useClient();
  const allowed = useCanCall("relay.syncNow");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const why = !status.helperPresent ? "Agent Relay's helper skill isn't installed." : undefined;
  async function run() {
    if (busy) return;
    setBusy(true);
    setResult(undefined);
    try {
      const { result: r } = await client.call("relay.syncNow", {});
      const first =
        String(r?.report ?? "")
          .trim()
          .split("\n")[0] ?? "";
      setResult(
        r?.exitCode === 0
          ? { ok: true, text: first || "Synced." }
          : {
              ok: false,
              text: `Sync failed (exit ${r?.exitCode ?? "?"})${first ? `: ${first}` : "."}`,
            },
      );
    } catch (err) {
      setResult({ ok: false, text: callFailure(err) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {result && <StatusLine ok={result.ok}>{result.text}</StatusLine>}
      <Button
        busy={busy}
        disabled={!allowed || !!why}
        {...(why ? { tip: why } : {})}
        onClick={() => void run()}
      >
        Sync now
      </Button>
    </>
  );
}

export function Relay() {
  const { status, phase } = useRelay();
  const [about, setAbout] = useState(false);
  const missing = !!status && notInstalled(status);
  const agents = status ? (Object.entries(status.agents) as [ProviderId, RelayAgent][]) : [];
  return (
    <>
      <SectionHead
        title="Agent Relay"
        icon={<img src={relayIcon} alt="" width={28} height={28} />}
        sub={`Keeps your skills and your own instruction files the same on every computer.${missing ? "" : " Mythra reads what Relay set up and changes nothing here."}`}
      />
      {!status ? (
        <Group>
          <Row
            title={
              phase === "error" ? "Couldn't read Agent Relay's status" : "Looking for Agent Relay…"
            }
          />
        </Group>
      ) : missing ? (
        <NotInstalled onAbout={() => setAbout(true)} />
      ) : (
        <>
          <Group>
            <Row
              title="Sync"
              desc={
                <>
                  <StatusLine ok={syncLine(status).ok}>{syncLine(status).text}</StatusLine>
                  {status.errors.map((e) => (
                    <Problem key={e}>{e}</Problem>
                  ))}
                </>
              }
            >
              <SyncNow status={status} />
            </Row>
            <Row
              title="Library folder"
              desc={
                status.libraryPath ? (
                  <span className={styles.mono}>{status.libraryPath}</span>
                ) : (
                  "None found."
                )
              }
            />
            <Row
              title="Skills"
              desc={`${status.deployedSkills} ${status.deployedSkills === 1 ? "skill" : "skills"} set up for your agents.`}
            />
          </Group>
          {agents.length > 0 && (
            <Group title="What each agent gets">
              {agents.map(([id, a]) => (
                <Row
                  key={id}
                  icon={<ProviderLogo provider={{ id }} size={16} />}
                  title={providerName({ id })}
                  desc={
                    a.enabled ? (
                      <>
                        {a.skillsDir && (
                          <div>
                            Skills in <span className={styles.mono}>{a.skillsDir}</span>
                          </div>
                        )}
                        {a.globalFilePath && (
                          <div>
                            Instructions in <span className={styles.mono}>{a.globalFilePath}</span>
                          </div>
                        )}
                      </>
                    ) : (
                      "Relay doesn't sync this agent."
                    )
                  }
                />
              ))}
            </Group>
          )}
          <Button variant="ghost" size="sm" className={styles.about} onClick={() => setAbout(true)}>
            About Agent Relay
          </Button>
        </>
      )}
      <AboutRelay open={about} onClose={() => setAbout(false)} />
    </>
  );
}
