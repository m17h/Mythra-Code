// legacy/brand holds the only 1.x assets that carry over (PLAN.md section 5).

import { packageName as client } from "@mythra/client";
import logoUrl from "../../../legacy/brand/mythra-code-logo.svg";

/**
 * Placeholder page. The real UI is designed from scratch (PLAN.md section 5, M0.12/M0.13);
 * nothing here is a design decision.
 */
export function App() {
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        margin: 0,
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <figure style={{ textAlign: "center", margin: 0 }}>
        <img src={logoUrl} alt="Mythra Code" width={160} height={160} />
        <figcaption style={{ opacity: 0.6, fontSize: 13 }}>Mythra Code 2.0 · {client}</figcaption>
      </figure>
    </main>
  );
}
