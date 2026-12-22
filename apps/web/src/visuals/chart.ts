// A ChartSpec (protocol visuals.ts) as a Chart.js 4 configuration. Plain data only, so it can be
// serialized into the sandboxed frame; the frame adds the unit formatters itself.
import type { ChartSpec } from "@mythra/protocol";

/** A neutral categorical palette, used until the design tokens supply one. */
export const DEFAULT_PALETTE = [
  "#4c78a8",
  "#f58518",
  "#54a24b",
  "#e45756",
  "#72b7b2",
  "#eeca3b",
  "#b279a2",
  "#ff9da6",
  "#9d755d",
  "#bab0ac",
] as const;

const withAlpha = (hex: string, alpha: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? hex + alpha : hex);

export function chartConfig(
  spec: ChartSpec,
  theme: "light" | "dark",
  palette: readonly string[] = DEFAULT_PALETTE,
) {
  const text = theme === "dark" ? "#d4d4d8" : "#3f3f46";
  const grid = theme === "dark" ? "#3f3f4680" : "#e4e4e7";
  const color = (i: number) => palette[i % palette.length] ?? DEFAULT_PALETTE[0];
  const round = spec.type === "pie" || spec.type === "doughnut";
  const datasets = spec.series.map((s, i) =>
    round
      ? {
          label: s.name,
          data: s.values,
          backgroundColor: spec.labels.map((_, j) => color(j)),
          borderColor: theme === "dark" ? "#18181b" : "#ffffff",
        }
      : {
          label: s.name,
          data: s.values,
          borderColor: color(i),
          backgroundColor: withAlpha(color(i), spec.type === "area" ? "40" : "cc"),
          fill:
            spec.type === "area" ? (spec.stacked ? (i === 0 ? "origin" : "-1") : "origin") : false,
          tension: 0.25,
          spanGaps: false,
          pointRadius: spec.labels.length > 60 ? 0 : 3,
        },
  );
  const axis = (title: string | undefined, stacked: boolean) => ({
    stacked,
    grid: { color: grid },
    ticks: { color: text },
    ...(title ? { title: { display: true, text: title, color: text } } : {}),
  });
  const horizontal = spec.type === "bar" && spec.horizontal === true;
  const stacked = spec.stacked === true;
  return {
    type: spec.type === "area" ? "line" : spec.type,
    data: { labels: spec.labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      locale: "en-US", // the app's own (locale.ts), not the computer's
      color: text,
      ...(horizontal ? { indexAxis: "y" } : {}),
      plugins: {
        legend: { display: spec.series.length > 1 || round, labels: { color: text } },
      },
      ...(round
        ? {}
        : {
            scales: {
              x: axis(horizontal ? spec.yLabel : spec.xLabel, stacked),
              y: axis(horizontal ? spec.xLabel : spec.yLabel, stacked),
            },
          }),
    },
  };
}
