import { useCallback, useEffect, useRef } from "react";
import type { ClaudeEvent } from "../lib/claude";
import type { ClaudeEventContext } from "../lib/claudeEvents";
import { createProviderIntake, type ProviderIntake } from "../lib/engine/providerIntake";

/** Returns the same route the native listener uses, for recovered events. */
export function useClaudeEvents(context: ClaudeEventContext): (event: ClaudeEvent) => void {
  const contextRef = useRef(context);
  contextRef.current = context;
  const intakeRef = useRef<{ create: typeof createProviderIntake; intake: ProviderIntake } | null>(null);
  // Rebuilt only when the intake module itself is hot-replaced in development.
  if (intakeRef.current?.create !== createProviderIntake) {
    intakeRef.current = { create: createProviderIntake, intake: createProviderIntake({ claude: () => contextRef.current }) };
  }

  useEffect(() => {
    const intake = intakeRef.current!.intake;
    void intake.start();
    return () => intake.dispose();
  }, []);
  return useCallback((event: ClaudeEvent) => intakeRef.current!.intake.deliverClaude(event), []);
}
