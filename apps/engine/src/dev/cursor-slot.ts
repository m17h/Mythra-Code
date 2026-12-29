// The UI dev harness's Cursor: not installed, as on most computers, or set up (`--all-providers`) on
// the scripted fake provider, with a sign-in of its own (sign-in-slot.ts) and its month's windows (U7).
import { createFakeAdapter, type FakeScript, type ProviderAdapter } from "@mythra/provider-kit";
import { type DevSignIn, devSignedIn, devSignIn } from "./sign-in-slot.ts";

export function cursorDevAdapter(
  base: FakeScript,
  installed: boolean,
  signIn: Pick<DevSignIn, "run"> & { home: string },
): ProviderAdapter {
  const fake = createFakeAdapter({
    script: base,
    models: [
      { id: "auto", label: "Auto", default: true },
      { id: "composer-1", label: "Composer 1" },
    ],
    closeGraceMs: 300,
  });
  return {
    ...fake,
    displayName: "Cursor",
    logo: "cursor",
    detect: async (ctx) => {
      if (!installed) {
        return { status: "notInstalled", error: "The Cursor Agent CLI isn't installed." };
      }
      return devSignedIn(signIn.home, true) ? fake.detect(ctx) : { status: "signedOut" };
    },
    limits: {
      read: async () => {
        const resetsAt = new Date(Date.now() + 14 * 86_400_000).toISOString();
        const month = (window: string, usedPercent: number) => ({ window, usedPercent, resetsAt });
        const windows = [month("monthly", 38), month("monthly Auto", 46), month("monthly API", 9)];
        return { kind: "snapshot", windows };
      },
      subscribe: () => () => {},
    },
    signIn: devSignIn({ run: signIn.run, kind: "terminal", homeOf: () => signIn.home }),
  };
}
