import type { EntityOf } from "@mythra/client";
import { type ReactNode, useMemo, useState } from "react";
import { ProviderLogo, providerName } from "../../composer/ProviderLogo.tsx";
import { useModels } from "../../composer/useModels.ts";
import { byText, count } from "../../locale.ts";
import { Button } from "../../ui/Button.tsx";
import { Segmented } from "../../ui/Field.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useThreadTitles } from "../data.ts";
import { formatTokens, formatUsd } from "../math.ts";
import styles from "./History.module.css";
import type { History, HistoryAmount } from "./historyData.ts";
import { totalTokens } from "./historyFormat.ts";

type By = "provider" | "model" | "project" | "thread" | "account";
type Col =
  "name" | "requests" | "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite" | "cost";
type Provider = EntityOf<"provider">;

const BY: readonly { value: By; label: string }[] = [
  { value: "provider", label: "Provider" },
  { value: "model", label: "Model" },
  { value: "project", label: "Project" },
  { value: "thread", label: "Thread" },
];
/** With more than one sign-in of a provider (M3.38), usage also splits by account. */
const BY_ACCOUNT = [...BY, { value: "account", label: "Account" }] as const;
const COLS: readonly { key: Exclude<Col, "name">; label: string }[] = [
  { key: "requests", label: "Requests" },
  { key: "input", label: "Input" },
  { key: "output", label: "Output" },
  { key: "reasoning", label: "Reasoning" },
  { key: "cacheRead", label: "Cache reads" },
  { key: "cacheWrite", label: "Cache writes" },
  { key: "cost", label: "Est. cost" },
];
const FIRST = 12;

interface Row {
  key: string;
  sortName: string;
  name: ReactNode;
  amount: HistoryAmount;
}

function value(a: HistoryAmount, col: Exclude<Col, "name">): number {
  if (col === "requests") return a.requests;
  if (col === "cost") return a.costUsd;
  return a.tokens[col];
}

/**
 * The range's usage by provider, model, project, Mythra thread or (with more than one sign-in of a
 * provider, M3.38) account, sortable by any column (largest cost first); the cost column is named
 * for the billing shown. A model the pricing table doesn't
 * know shows "no price", never $0; a row that mixes priced and unpriced models is marked, and the
 * note under the table says what that means.
 */
export function HistoryBreakdown({
  history,
  providers,
  costLabel,
}: {
  history: History;
  providers: ReadonlyMap<string, Provider>;
  costLabel: string;
}) {
  const [chosen, setBy] = useState<By>("provider");
  // An engine before M3.38 sends no accounts; one sign-in each needs no account column.
  const splits =
    (history.accounts ?? []).some((a) => a.account !== "main") ||
    [...providers.values()].some((p) => (p.accounts?.length ?? 0) > 1);
  const by: By = chosen === "account" && !splits ? "provider" : chosen;
  const [sort, setSort] = useState<{ col: Col; desc: boolean }>({ col: "cost", desc: true });
  const [all, setAll] = useState(false);
  const ids = useMemo(() => [...providers.keys()].sort(), [providers]);
  const listed = useModels(ids);
  const titles = useThreadTitles(by === "thread");

  const rows = useMemo((): Row[] => {
    const provider = (id: string) => providers.get(id) ?? { id: id as Provider["id"] };
    const named = (id: string, label: string, tip?: string): ReactNode => (
      <span className={styles.name} data-tip={tip}>
        <ProviderLogo provider={provider(id)} />
        <span className={styles.truncate}>{label}</span>
      </span>
    );
    if (by === "provider") {
      return history.providers.map((p) => {
        const label = providerName(provider(p.provider));
        return {
          key: p.provider,
          sortName: label,
          name: named(p.provider, label),
          amount: p.amount,
        };
      });
    }
    if (by === "model") {
      return history.models.map((m) => {
        // The provider's own name for a model it still offers, else the pricing table's.
        const offered = (listed.get(m.provider) ?? []).find(
          (x) => x.id === m.model || x.pricingKey === m.model,
        );
        const label = offered?.label ?? m.label ?? m.model;
        return {
          key: `${m.provider}/${m.model}`,
          sortName: label,
          name: named(m.provider, label, label === m.model ? undefined : m.model),
          amount: m.amount,
        };
      });
    }
    if (by === "account") {
      return (history.accounts ?? []).map((a) => {
        const own = providers.get(a.provider)?.accounts?.find((x) => x.id === a.account);
        // A removed account keeps its usage; it has no name any more.
        const label =
          own?.name ?? (a.account === "main" ? "Your own sign-in" : "A removed account");
        return {
          key: `${a.provider}/${a.account}`,
          sortName: label,
          name: named(a.provider, label, own?.email),
          amount: a.amount,
        };
      });
    }
    if (by === "thread") {
      // An engine from before M3.36 sends no threads.
      return (history.threads ?? []).map((t) => {
        const label = t.threadId
          ? (titles.get(t.threadId) ?? "A thread no longer listed")
          : "Outside Mythra";
        return {
          key: t.threadId ?? "",
          sortName: label,
          name: (
            <span className={styles.name}>
              <span className={t.threadId ? styles.truncate : `${styles.truncate} ${styles.quiet}`}>
                {label}
              </span>
            </span>
          ),
          amount: t.amount,
        };
      });
    }
    return history.projects.map((p, i) => ({
      key: `${p.projectId ?? ""}|${p.path ?? ""}|${i}`,
      sortName: p.name ?? "",
      name: (
        <span className={styles.name} data-tip={p.path ?? undefined}>
          <span className={p.name ? styles.projectName : `${styles.projectName} ${styles.quiet}`}>
            {p.name ?? "No folder"}
          </span>
          {p.path && <span className={`${styles.truncate} ${styles.path}`}>{p.path}</span>}
        </span>
      ),
      amount: p.amount,
    }));
  }, [by, history, providers, listed, titles]);

  const sorted = useMemo(() => {
    const dir = sort.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      if (sort.col === "name") return dir * byText(a.sortName, b.sortName);
      return (
        dir * (value(a.amount, sort.col) - value(b.amount, sort.col)) ||
        totalTokens(b.amount) - totalTokens(a.amount)
      );
    });
  }, [rows, sort]);

  const shown = all ? sorted : sorted.slice(0, FIRST);
  const partly = shown.some((r) => r.amount.unpricedTokens > 0 && r.amount.costUsd > 0);
  const head = (col: Col, label: string) => {
    const on = sort.col === col;
    return (
      <th
        key={col}
        scope="col"
        aria-sort={on ? (sort.desc ? "descending" : "ascending") : undefined}
      >
        <button
          type="button"
          className={styles.sortBtn}
          onClick={() => setSort({ col, desc: on ? !sort.desc : col !== "name" })}
        >
          {label}
          <span
            className={styles.sortMark}
            data-on={on || undefined}
            data-asc={(on && !sort.desc) || undefined}
          >
            <Icon name="chevron-down" size={12} />
          </span>
        </button>
      </th>
    );
  };

  return (
    <section className={styles.block} aria-labelledby="history-by">
      <div className={styles.blockHead}>
        <h3 id="history-by" className={styles.blockTitle}>
          By {by}
        </h3>
        <Segmented
          label="Break usage down by"
          options={splits ? BY_ACCOUNT : BY}
          value={by}
          onChange={setBy}
        />
      </div>
      {sorted.length === 0 ? (
        <p className={styles.empty}>No requests in this range.</p>
      ) : (
        <div className={styles.wide}>
          <table className={styles.tbl}>
            <thead>
              <tr>
                {head("name", BY_ACCOUNT.find((b) => b.value === by)?.label ?? "")}
                {COLS.map((c) => head(c.key, c.key === "cost" ? costLabel : c.label))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const a = r.amount;
                const noPrice = a.costUsd === 0 && a.unpricedTokens > 0;
                const mixed = a.unpricedTokens > 0 && a.costUsd > 0;
                return (
                  <tr key={r.key}>
                    <td>{r.name}</td>
                    <td>{count(a.requests)}</td>
                    <td>{formatTokens(a.tokens.input)}</td>
                    <td>{formatTokens(a.tokens.output)}</td>
                    <td>{formatTokens(a.tokens.reasoning)}</td>
                    <td>{formatTokens(a.tokens.cacheRead)}</td>
                    <td>{formatTokens(a.tokens.cacheWrite)}</td>
                    <td
                      className={noPrice ? styles.quiet : styles.cost}
                      data-tip={
                        noPrice
                          ? "Not in the pricing table, so its tokens aren't in the estimate"
                          : mixed
                            ? `Leaves out ${formatTokens(a.unpricedTokens)} tokens with no price`
                            : undefined
                      }
                    >
                      {noPrice ? "no price" : formatUsd(a.costUsd)}
                      {mixed && <span className={styles.mark}>*</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(sorted.length > FIRST || partly) && (
        <div className={styles.tableFoot}>
          {partly && <p>* Leaves out tokens of models the pricing table has no price for.</p>}
          {sorted.length > FIRST && (
            <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)}>
              {all ? "Show fewer" : `Show all ${sorted.length}`}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
