// A ChartSpec (protocol visuals.ts) as a Chart.js 4 configuration. Plain data only, so it can be
// serialized into the sandboxed frame; the frame adds the unit formatters itself. Colours, fonts and the
// tooltip are the frame's defaults (page-chart.ts), the same ones a page's own charts get.
import type { ChartSpec } from "@mythra/protocol";

export function chartConfig(spec: ChartSpec) {
  const round = spec.type === "pie" || spec.type === "doughnut";
  const datasets = spec.series.map((s, i) => ({
    label: s.name,
    data: s.values,
    ...(round
      ? {}
      : {
          fill:
            spec.type === "area" ? (spec.stacked ? (i === 0 ? "origin" : "-1") : "origin") : false,
          ...(spec.labels.length > 60 ? { pointRadius: 0 } : {}),
        }),
  }));
  const axis = (title: string | undefined, stacked: boolean) => ({
    stacked,
    ticks: {},
    ...(title ? { title: { display: true, text: title } } : {}),
  });
  const horizontal = spec.type === "bar" && spec.horizontal === true;
  const stacked = spec.stacked === true;
  return {
    type: spec.type === "area" ? "line" : spec.type,
    data: { labels: spec.labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      ...(horizontal ? { indexAxis: "y" } : {}),
      plugins: { legend: { display: spec.series.length > 1 || round } },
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
