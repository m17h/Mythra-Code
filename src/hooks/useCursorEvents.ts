import { useEffect, useRef } from "react";
import type { CursorEventContext } from "../lib/cursorEvents";
import { createProviderIntake, type ProviderIntake } from "../lib/engine/providerIntake";

export function useCursorEvents(context: CursorEventContext): void {
  const contextRef = useRef(context);
  contextRef.current = context;
  const intakeRef = useRef<{ create: typeof createProviderIntake; intake: ProviderIntake } | null>(null);
  // Rebuilt only when the intake module itself is hot-replaced in development.
  if (intakeRef.current?.create !== createProviderIntake) {
    intakeRef.current = { create: createProviderIntake, intake: createProviderIntake({ cursor: () => contextRef.current }) };
  }
  useEffect(() => {
    const intake = intakeRef.current!.intake;
    void intake.start();
    return () => intake.dispose();
  }, []);
}
