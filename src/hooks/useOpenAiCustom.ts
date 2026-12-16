import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasOpenAiCustomKey } from "../lib/codex";
import { fetchOpenAiCustomModels, mergeOpenAiCustomModels, normalizeOpenAiCustomBaseUrl, openAiCustomErrorText, type OpenAiCustomModel } from "../lib/openaiCustom";
import { noteProviderAuthChanged } from "../lib/providerAuth";
import { settleStateWrite } from "../lib/storage";
import type { AppSettings } from "../types";

export type OpenAiCustomCheck = { ok: true; models: number } | { ok: false; error: string };

/** Experiential Labs' key state and catalog, for the saved base URL. */
export function useOpenAiCustom(settings: Pick<AppSettings, "openaiCustomBaseUrl" | "openaiCustomModels">) {
  const { openaiCustomBaseUrl, openaiCustomModels } = settings;
  const savedUrl = useMemo(() => {
    const url = normalizeOpenAiCustomBaseUrl(openaiCustomBaseUrl);
    return url.ok ? url.url : "";
  }, [openaiCustomBaseUrl]);
  const [keyStored, setKeyStored] = useState(false);
  // Advances on each key save, so replacing a key reads the list again.
  const [keyRevision, setKeyRevision] = useState(0);
  const [listed, setListed] = useState<OpenAiCustomModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const savedUrlRef = useRef(savedUrl);
  const requestRef = useRef(0);

  // Whether the key counts as saved depends on the saved URL, so ask again when it moves.
  useEffect(() => {
    let current = true;
    void settleStateWrite("kiwi.settings").catch(() => undefined).then(hasOpenAiCustomKey).catch(() => false)
      .then((stored) => { if (current) setKeyStored(stored); });
    return () => { current = false; };
  }, [savedUrl]);

  useEffect(() => {
    if (savedUrlRef.current === savedUrl) return;
    savedUrlRef.current = savedUrl;
    // The URL decides who bills the key, so a parent run must notice it moved.
    noteProviderAuthChanged("openai_custom");
    // Another endpoint's models mean nothing here.
    setListed([]);
  }, [savedUrl]);

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    setError("");
    if (!savedUrl) { setLoading(false); return; }
    setLoading(true);
    try {
      const models = await fetchOpenAiCustomModels(savedUrl);
      if (requestRef.current === request) setListed(models);
    } catch (reason) {
      // Ready never depends on this: an added model works without a list.
      if (requestRef.current === request) setError(openAiCustomErrorText(reason));
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  }, [savedUrl]);

  useEffect(() => {
    if (keyStored) { void refresh(); return; }
    requestRef.current += 1;
    setListed([]);
    setLoading(false);
    setError("");
  }, [keyRevision, keyStored, refresh]);

  /** Tries the URL as typed in Settings. Its models only join the pickers once that URL is the saved one. */
  const check = useCallback(async (typedUrl: string): Promise<OpenAiCustomCheck> => {
    const url = normalizeOpenAiCustomBaseUrl(typedUrl);
    if (!url.ok) return { ok: false, error: url.error };
    try {
      const models = await fetchOpenAiCustomModels(url.url);
      if (url.url === savedUrlRef.current) {
        requestRef.current += 1;
        setListed(models);
        setLoading(false);
        setError("");
      }
      return { ok: true, models: models.length };
    } catch (reason) {
      return { ok: false, error: openAiCustomErrorText(reason) };
    }
  }, []);

  const keyChanged = useCallback((stored: boolean) => {
    setKeyStored(stored);
    setKeyRevision((current) => current + 1);
  }, []);

  const models = useMemo(() => mergeOpenAiCustomModels(openaiCustomModels, listed), [listed, openaiCustomModels]);
  return { keyStored, ready: keyStored && Boolean(savedUrl), models, loading, error, refresh, check, keyChanged };
}
