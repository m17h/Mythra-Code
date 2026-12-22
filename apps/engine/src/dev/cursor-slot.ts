// The UI dev harness's Cursor: not installed, as on most computers, or set up (`--all-providers`) on
// the scripted fake provider.
import { createFakeAdapter, type FakeScript, type ProviderAdapter } from "@mythra/provider-kit";

export function cursorDevAdapter(base: FakeScript, installed: boolean): ProviderAdapter {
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
    detect: async (ctx) =>
      installed
        ? fake.detect(ctx)
        : { status: "notInstalled", error: "The Cursor Agent CLI isn't installed." },
  };
}
