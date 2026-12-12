import { useEffect, useLayoutEffect } from "react";
import type { TranscriptSavePorts } from "../lib/engine/transcriptSaves";
import { desktopSession } from "./desktopSession";

export function useTranscriptSaves(ports: TranscriptSavePorts) {
  useLayoutEffect(() => desktopSession.updateTranscripts(ports));
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) desktopSession.transcripts.checkpoint();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  return desktopSession.transcripts;
}
