// The thread the user is looking at right now: on screen, with the window in front
// (frame/notifications.ts says so). The engine keeps what was seen; until it has heard, the Inbox
// count already leaves this thread out, so work that ends under the user's eyes never blinks there.
import { newValue } from "./value.ts";

export const seeing = newValue<string | null>(null);
