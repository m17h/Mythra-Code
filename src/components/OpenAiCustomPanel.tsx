import { useEffect, useId, useState } from "react";
import { Plus, RotateCcw, Trash2, X } from "lucide-react";
import { PixelWorkingMark } from "./PixelWorkingMark";
import type { useOpenAiCustom } from "../hooks/useOpenAiCustom";
import { DEFAULT_OPENAI_CUSTOM_BASE_URL } from "../lib/appConfig";
import { saveOpenAiCustomKey } from "../lib/codex";
import { normalizeOpenAiCustomBaseUrl, OPENAI_CUSTOM_NAME, openAiCustomErrorText, openAiCustomModelError } from "../lib/openaiCustom";
import type { AppSettings, OpenAiCustomModelEntry } from "../types";
import { SettingInfo } from "./SettingsBits";
import "./ProviderApiKeyPanel.css";
import "./OpenAiCustomPanel.css";

export type OpenAiCustomConnection = ReturnType<typeof useOpenAiCustom>;
type Busy = "saving" | "removing" | "checking" | null;
type Note = { text: string; error?: boolean } | null;

/** "128,000" and "128000" both read as a size; anything else is a mistake. */
function parseContextWindow(text: string): number | undefined | null {
  const digits = text.trim().replace(/[,\s_]/g, "");
  if (!digits) return undefined;
  return /^\d{1,9}$/.test(digits) && Number(digits) > 0 ? Number(digits) : null;
}

/**
 * Key, base URL and models for Experiential Labs. The key saves at once. The
 * URL is typed freely and only takes effect with Save, because turns send the
 * key to whichever URL is saved.
 */
export function OpenAiCustomPanel({ visible, connection, settings, urlText, onUrlText, onChange }: {
  visible: boolean;
  connection: OpenAiCustomConnection;
  settings: AppSettings;
  /** The URL as typed but not saved. Null while the field shows the saved one. */
  urlText: string | null;
  onUrlText: (text: string | null) => void;
  onChange: (edit: (current: AppSettings) => AppSettings) => void;
}) {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [keyNote, setKeyNote] = useState<Note>(null);
  const [checkNote, setCheckNote] = useState<Note>(null);
  const [modelId, setModelId] = useState("");
  const [contextText, setContextText] = useState("");
  const [modelError, setModelError] = useState("");
  // A pasted key never waits in a closed panel.
  useEffect(() => { if (!visible) setKey(""); }, [visible]);

  const saved = settings.openaiCustomBaseUrl;
  const typed = urlText ?? saved;
  const url = normalizeOpenAiCustomBaseUrl(typed);
  const unsaved = urlText !== null && (!url.ok || url.url !== saved);
  const added = settings.openaiCustomModels;

  const storeKey = async (remove = false) => {
    const submitted = remove ? "" : key.trim();
    if (busy || (!remove && !submitted)) return;
    setKey("");
    setBusy(remove ? "removing" : "saving");
    setKeyNote(null);
    setCheckNote(null);
    try {
      await saveOpenAiCustomKey(submitted);
      connection.keyChanged(!remove);
      setKeyNote({ text: remove ? "Key removed" : "New key saved securely on this device" });
    } catch (reason) {
      setKeyNote({ text: openAiCustomErrorText(reason), error: true });
    } finally {
      setBusy(null);
    }
  };

  const saveUrl = () => {
    if (!url.ok) return;
    onUrlText(null);
    setKeyNote(null);
    setCheckNote(null);
    if (url.url !== saved) onChange((current) => ({ ...current, openaiCustomBaseUrl: url.url }));
  };

  const check = async () => {
    if (busy || !url.ok) return;
    setBusy("checking");
    setCheckNote(null);
    const result = await connection.check(typed);
    setBusy(null);
    setCheckNote(!result.ok ? { text: result.error, error: true }
      : { text: result.models ? `Connected. The server lists ${result.models} usable model${result.models === 1 ? "" : "s"}.` : "Connected, but the server lists no usable models. Add one by ID below." });
  };

  const addModel = () => {
    const contextWindow = parseContextWindow(contextText);
    const problem = openAiCustomModelError(modelId, added) ?? (contextWindow === null ? "Enter the context window as a number of tokens, such as 128000." : null);
    setModelError(problem ?? "");
    if (problem) return;
    const entry: OpenAiCustomModelEntry = { id: modelId.trim(), ...(contextWindow ? { contextWindow } : {}) };
    onChange((current) => ({
      ...current,
      openaiCustomModels: [...current.openaiCustomModels, entry],
      // A default provider without a model can't start a thread; the first model completes it.
      ...(current.provider === "openai_custom" && !current.model ? { model: entry.id } : {}),
    }));
    setModelId("");
    setContextText("");
  };

  return (
    <div className="credential-panel stacked provider-api-key openai-custom-panel" data-settings-row="openai-custom-key">
      <div className="credential-status">
        <div>
          <strong>API key</strong>
          <small role="status">{keyNote && !keyNote.error ? keyNote.text : connection.keyStored ? "Saved securely on this device" : "No key saved"}</small>
        </div>
      </div>
      <div className="key-input-row">
        <input
          type="password"
          aria-label={`${OPENAI_CUSTOM_NAME} API key`}
          autoComplete="new-password"
          spellCheck={false}
          value={key}
          placeholder={connection.keyStored ? "Paste a new key to replace the saved one" : "xpl_…"}
          onChange={(event) => setKey(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void storeKey(); } }}
        />
        <button type="button" className="secondary-button" onClick={() => void storeKey()} disabled={!key.trim() || Boolean(busy)}>
          {busy === "saving" && <PixelWorkingMark size="md" />} Save key
        </button>
        {connection.keyStored && (
          <button type="button" className="secondary-button" onClick={() => void storeKey(true)} disabled={Boolean(busy)}>
            {busy === "removing" ? <PixelWorkingMark size="md" /> : <Trash2 size={14} />} Remove
          </button>
        )}
      </div>
      {keyNote?.error && <small className="provider-api-error" role="alert">{keyNote.text}</small>}
      <small className="provider-api-help">
        Everything you run with {OPENAI_CUSTOM_NAME} is billed to this key.
        <SettingInfo label={`About ${OPENAI_CUSTOM_NAME}`}>A gateway that runs models from several makers with one key. It never uses your other accounts, plans or keys. Prices aren’t known here, so Usage shows tokens without a cost. Sub-agents ask before they spend with this key.</SettingInfo>
      </small>

      <label className="field-label" htmlFor={`${id}-url`}><span>Base URL</span></label>
      <div className="key-input-row">
        <input
          id={`${id}-url`}
          value={typed}
          placeholder={DEFAULT_OPENAI_CUSTOM_BASE_URL}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-invalid={!url.ok}
          aria-describedby={`${id}-url-help`}
          onChange={(event) => { onUrlText(event.target.value === saved ? null : event.target.value); setCheckNote(null); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveUrl(); } }}
        />
        <button type="button" className="secondary-button" onClick={saveUrl} disabled={!unsaved || !url.ok}>Save URL</button>
      </div>
      <small id={`${id}-url-help`} className={url.ok ? "provider-api-help" : "provider-api-error"} role={url.ok ? undefined : "alert"}>
        {!url.ok ? url.error
          : unsaved ? `Not saved yet. Messages still go to ${saved}.`
            : "Keep the default for Experiential Labs, or use your own gateway’s address. It must support the Responses API."}
      </small>
      <div className="credential-status">
        <small className={checkNote?.error ? "provider-api-error" : undefined} role={checkNote?.error ? "alert" : "status"}>
          {checkNote?.text ?? "Sends your saved key to the URL above and loads its model list."}
        </small>
        <button type="button" className="secondary-button" onClick={() => void check()} disabled={Boolean(busy) || !url.ok}>
          {busy === "checking" ? <PixelWorkingMark size="md" /> : <RotateCcw size={14} />} Check connection
        </button>
      </div>

      <label className="field-label" htmlFor={`${id}-model`}><span>Add a model by ID</span></label>
      <div className="key-input-row">
        <input
          id={`${id}-model`}
          value={modelId}
          placeholder="Model ID"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-invalid={Boolean(modelError)}
          aria-describedby={`${id}-model-help`}
          onChange={(event) => { setModelId(event.target.value); setModelError(""); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addModel(); } }}
        />
        <input
          className="openai-custom-context"
          value={contextText}
          inputMode="numeric"
          placeholder="Context (optional)"
          aria-label="Context window in tokens (optional)"
          aria-describedby={`${id}-model-help`}
          onChange={(event) => { setContextText(event.target.value); setModelError(""); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addModel(); } }}
        />
        <button type="button" className="secondary-button" onClick={addModel} disabled={!modelId.trim()}><Plus size={14} /> Add</button>
      </div>
      <small id={`${id}-model-help`} className={modelError ? "provider-api-error" : "provider-api-help"} role={modelError ? "alert" : undefined}>
        {modelError || "Works even if the server doesn’t list the model, as long as your key can use it."}
      </small>
      {added.length > 0 && (
        <ul className="openai-custom-models" aria-label="Added models">
          {added.map((model) => (
            <li key={model.id}>
              <span title={model.id}>{model.id}</span>
              {model.contextWindow ? <small>{model.contextWindow.toLocaleString("en-US")} tokens</small> : null}
              <button type="button" className="icon-button" title={`Remove ${model.id}`} aria-label={`Remove ${model.id}`} onClick={() => onChange((current) => ({ ...current, openaiCustomModels: current.openaiCustomModels.filter((entry) => entry.id !== model.id) }))}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
