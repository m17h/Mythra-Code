import { useEffect, useRef } from "react";
import { createProviderIntake, type CodexIntakeContext, type ProviderIntake } from "../lib/engine/providerIntake";

/**
 * Subscribes to Codex events exactly once for the component's lifetime.
 * The context is read through a ref on every event, so settings changes and
 * fresh callbacks apply immediately without tearing down the subscription
 * (which would drop events arriving during the re-subscribe window).
 * The subscription, admission gate and early-event buffer live in
 * `src/lib/engine/providerIntake.ts`.
 */
export function useCodexEvents(context: CodexIntakeContext): void {
  const contextRef = useRef(context);
  contextRef.current = context;
  const intakeRef = useRef<{ create: typeof createProviderIntake; intake: ProviderIntake } | null>(null);
  // Rebuilt only when the intake module itself is hot-replaced in development.
  if (intakeRef.current?.create !== createProviderIntake) {
    intakeRef.current = { create: createProviderIntake, intake: createProviderIntake({ codex: () => contextRef.current }) };
  }

  useEffect(() => {
    const intake = intakeRef.current!.intake;
    void intake.start();
    return () => intake.dispose();
  }, []);
}
