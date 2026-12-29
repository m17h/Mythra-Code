// The UI dev harness's Cursor: not installed, as on most computers, or set up (`--all-providers`) on
// the scripted fake provider, with a sign-in of its own (sign-in-slot.ts).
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
    signIn: devSignIn({ run: signIn.run, kind: "terminal", homeOf: () => signIn.home }),
  };
}
