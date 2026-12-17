import { useEffect, useState } from "react";
import { recentAuditRows, type AuditRow } from "../../lib/codex";

/**
 * Advanced → Diagnostics: the last errors and thread-open timings, read from
 * the local audit log while the page is shown. Each list is an inset list in
 * the Diagnostics card; neither renders anything when it has nothing to say.
 */
export function RecentErrorsPanel({ active }: { active: boolean }) {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!active) return;
    recentAuditRows(20, "ui.error")
      .then((result) => { setRows(result); setUnavailable(false); })
      .catch(() => setUnavailable(true));
  }, [active]);
  if (unavailable || !rows.length) return null;
  return (
    <div className="set-log" data-settings-row="system.recent-errors">
      <h4 className="set-log-title">Recent errors</h4>
      <ul className="set-log-list">
        {rows.map((row) => {
          const message = typeof row.payload === "object" && row.payload !== null && "message" in row.payload
            ? String((row.payload as { message?: unknown }).message ?? "")
            : String(row.payload ?? "");
          return <li key={row.id}><time>{new Date(row.createdAt).toLocaleString()}</time><span>{message || row.kind}</span></li>;
        })}
      </ul>
    </div>
  );
}

function finiteMetric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatDiagnosticBytes(value: number | null): string | null {
  if (value === null) return null;
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function RecentPerformancePanel({ active }: { active: boolean }) {
  const [rows, setRows] = useState<AuditRow[]>([]);
  useEffect(() => {
    if (!active) return;
    recentAuditRows(10, "performance.threadOpen").then(setRows).catch(() => setRows([]));
  }, [active]);
  if (!rows.length) return null;
  return (
    <div className="set-log" data-settings-row="system.recent-thread-opens">
      <h4 className="set-log-title">Recent thread opens</h4>
      <ul className="set-log-list">
        {rows.map((row) => {
          const payload = record(row.payload);
          const durations = record(payload.durationMs);
          const history = record(payload.history);
          const processMemory = record(payload.processMemory);
          const transcriptCache = record(payload.transcriptCache);
          const timeline = finiteMetric(durations.timelineCommit);
          const ready = finiteMetric(durations.runtimeReady) ?? finiteMetric(durations.total);
          const bytes = formatDiagnosticBytes(finiteMetric(history.projectedBytes));
          const resident = formatDiagnosticBytes(finiteMetric(processMemory.managedProcessTreeResidentBytes));
          const cachedTranscriptBytes = formatDiagnosticBytes(finiteMetric(transcriptCache.estimatedBytes));
          const hydratedThreads = finiteMetric(transcriptCache.hydratedThreads);
          const summary = [
            String(payload.provider ?? "provider"),
            timeline === null ? null : `timeline ${Math.round(timeline)} ms`,
            ready === null ? null : `ready ${Math.round(ready)} ms`,
            bytes,
            cachedTranscriptBytes ? `${cachedTranscriptBytes} transcript cache${hydratedThreads === null ? "" : ` / ${Math.round(hydratedThreads)} threads`}` : null,
            resident ? `${resident} managed RSS` : null,
            payload.outcome && payload.outcome !== "completed" ? String(payload.outcome) : null,
          ].filter(Boolean).join(" · ");
          return <li key={row.id}><time>{new Date(row.createdAt).toLocaleString()}</time><span>{summary}</span></li>;
        })}
      </ul>
    </div>
  );
}
