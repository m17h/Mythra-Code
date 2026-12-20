import type { EntityOf } from "@mythra/client";
import type { Billing, UsageQuery, UsageRow } from "@mythra/protocol";
import { type ReactNode, useMemo, useState } from "react";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useProjects } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import { useThreadTitles, useUsageQuery } from "./data.ts";
import { formatTokens, formatUsd, type Range } from "./math.ts";
import styles from "./Usage.module.css";

type By = "model" | "provider" | "project" | "thread";
type Provider = EntityOf<"provider">;

const BY: readonly { value: By; label: string }[] = [
  { value: "model", label: "Model" },
  { value: "provider", label: "Provider" },
  { value: "project", label: "Project" },
  { value: "thread", label: "Thread" },
];
const GROUP: Record<By, UsageQuery["groupBy"]> = {
  model: ["provider", "model"],
  provider: ["provider"],
  project: ["project"],
  thread: ["thread"],
};

/** Where a row's tokens were billed, in the words Settings uses. */
function billingNote(billing: Billing, provider: Provider | undefined): string {
  if (billing === "apiKey") return "API key";
  if (billing === "cloud") return "Cloud account";
  if (billing === "unknown") return "Billing unknown";
  return provider?.auth.billing === "subscription" ? provider.auth.label : "Plan";
}

/** Paid rows by cost, then unpriced ones, then plan rows by tokens. */
function order(a: UsageRow, b: UsageRow): number {
  const rank = (r: UsageRow) =>
    r.amount.billing === "subscription" ? 2 : r.amount.estimatedCostUsd === null ? 1 : 0;
  const tokens = (r: UsageRow) => r.amount.inputTokens + r.amount.outputTokens;
  return (
    rank(a) - rank(b) ||
    (b.amount.estimatedCostUsd ?? 0) - (a.amount.estimatedCostUsd ?? 0) ||
    tokens(b) - tokens(a)
  );
}

/**
 * Usage per model, provider, project or thread over the chosen range. Each row says where it was
 * billed; plan rows say "in plan" rather than a dollar figure, and an unpriced model says "unknown".
 */
export function Breakdown({
  range,
  rangeLabel,
  providers,
}: {
  range: Range;
  rangeLabel: string;
  providers: ReadonlyMap<string, Provider>;
}) {
  const [by, setBy] = useState<By>("model");
  const q = useUsageQuery(range, GROUP[by]);
  const ids = useMemo(() => [...providers.keys()].sort(), [providers]);
  const models = useModels(ids);
  const { projects } = useProjects();
  const titles = useThreadTitles(by === "thread");
  const rows = useMemo(() => (q.rows ? [...q.rows].sort(order) : null), [q.rows]);

  const name = (r: UsageRow): ReactNode => {
    const provider = r.keys.provider ? providers.get(r.keys.provider) : undefined;
    const note = <span className={styles.billing}>{billingNote(r.amount.billing, provider)}</span>;
    if (by === "model" || by === "provider") {
      const id = r.keys.provider ?? "";
      const model = r.keys.model;
      const label =
        by === "provider"
          ? providerName({ id: id as Provider["id"] })
          : ((models.get(id) ?? []).find((m) => m.id === model || m.pricingKey === model)?.label ??
            model ??
            "Unknown model");
      return (
        <span className={styles.tm}>
          <ProviderLogo provider={{ id: id as Provider["id"] }} />
          <span>{label}</span>
          {note}
        </span>
      );
    }
    const key = r.keys[by] ?? "";
    const label =
      by === "project"
        ? key
          ? (projects.get(key as never)?.name ?? "A removed project")
          : "Outside a project"
        : key
          ? (titles.get(key) ?? "A thread no longer listed")
          : "Outside a thread";
    return (
      <span className={styles.tm}>
        <span className={styles.truncate}>{label}</span>
        {note}
      </span>
    );
  };

  return (
    <section className={styles.group} aria-labelledby="usage-by">
      <div className={styles.groupHead}>
        <h2 id="usage-by" className={styles.groupTitle}>
          By {by}
        </h2>
        <Segmented label="Group usage by" options={BY} value={by} onChange={setBy} />
      </div>
      {q.error && !rows ? (
        <div className={styles.state}>
          <p>Couldn't load usage: {q.error}</p>
          <Button size="sm" onClick={q.retry}>
            Try again
          </Button>
        </div>
      ) : !rows ? (
        <div className={styles.rowsSkeleton} aria-busy="true">
          <span />
          <span />
          <span />
        </div>
      ) : rows.length === 0 ? (
        <p className={styles.state}>No runs in {rangeLabel.toLowerCase()}.</p>
      ) : (
        <table className={styles.tbl} data-dimmed={q.refreshing || undefined}>
          <thead>
            <tr>
              <th scope="col">{BY.find((b) => b.value === by)?.label}</th>
              <th scope="col">Runs</th>
              <th scope="col">Input</th>
              <th scope="col">Output</th>
              <th scope="col">Cached</th>
              <th scope="col">Cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const plan = r.amount.billing === "subscription";
              const unknown = !plan && r.amount.estimatedCostUsd === null;
              return (
                <tr key={JSON.stringify([r.amount.billing, r.keys])}>
                  <td>{name(r)}</td>
                  <td>{r.turns.toLocaleString()}</td>
                  <td>{formatTokens(r.amount.inputTokens)}</td>
                  <td>{formatTokens(r.amount.outputTokens)}</td>
                  <td>{formatTokens(r.amount.cachedInputTokens)}</td>
                  <td
                    className={plan || unknown ? styles.quiet : styles.cost}
                    data-tip={
                      unknown
                        ? "This model isn't in the pricing table"
                        : plan
                          ? "Counts toward the plan's own limits"
                          : undefined
                    }
                  >
                    {plan ? "in plan" : formatUsd(r.amount.estimatedCostUsd)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {q.pricingTableDate && (
        <p className={styles.foot}>
          Costs are estimates from the pricing table dated {q.pricingTableDate}. Input doesn't
          include cached tokens.
        </p>
      )}
    </section>
  );
}
