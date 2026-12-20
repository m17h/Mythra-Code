// Errors adapters throw. Every code is definite: it says what did or didn't happen, so the engine
// never has to guess whether input reached the provider.

export type ProviderErrorCode =
  /** A turn is already running; nothing was written. The engine queues instead. */
  | "busy"
  /** Nothing is running to steer or interrupt. */
  | "notRunning"
  /** No open request with that id in this session (never issued, withdrawn or expired). */
  | "unknownRequest"
  /** The request was already answered; the first answer stands. */
  | "alreadyAnswered"
  /** Subscription plus an overriding API key, or no clear billing source. No content was sent. */
  | "billingAmbiguous"
  | "signedOut"
  | "notInstalled"
  /** The session or its process is gone. */
  | "closed"
  | "resumeFailed"
  | "unsupported"
  /** A stdin write didn't complete in time; delivery of that write is unknown. */
  | "writeTimeout"
  /** The input was written, but the provider never confirmed or refused it: delivery unknown. */
  | "deliveryUnknown"
  | "startTimeout"
  | "protocol";

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  constructor(code: ProviderErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ProviderError";
    this.code = code;
  }
}

export function isProviderError(e: unknown, code?: ProviderErrorCode): e is ProviderError {
  return e instanceof ProviderError && (code === undefined || e.code === code);
}
