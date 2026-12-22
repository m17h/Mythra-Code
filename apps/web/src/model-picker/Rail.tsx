// The model picker's left rail: Favorites, then the providers that are set up, as the engine reports
// them. While one isn't, a button under them opens Settings › Providers.
import { useRouter } from "@tanstack/react-router";
import type { Provider } from "../composer/binding.ts";
import { hasLogo, ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useSettingsNav } from "../routes/nav.ts";
import { Icon } from "../ui/Icon.tsx";
import { usePickerClose, usePickerInDialog } from "../ui/Picker/index.ts";
import styles from "./ModelPicker.module.css";

export const FAVORITES = "favorites";

export function Rail({
  providers,
  more,
  view,
  searching,
  panelId,
  onView,
}: {
  providers: readonly Provider[];
  /** Some aren't set up. */
  more: boolean;
  /** The provider's id, or FAVORITES. */
  view: string;
  /** Results come from every provider, so none reads as picked. */
  searching: boolean;
  panelId: string;
  onView: (view: string) => void;
}) {
  const tab = (id: string) => ({
    type: "button" as const,
    role: "tab" as const,
    "aria-selected": !searching && view === id,
    "aria-controls": panelId,
    tabIndex: view === id ? 0 : -1,
    className: styles.tab,
    onClick: () => onView(id),
  });
  return (
    <div className={styles.rail}>
      <div
        role="tablist"
        aria-label="Providers"
        aria-orientation="vertical"
        className={styles.tabs}
      >
        <button {...tab(FAVORITES)} aria-label="Favorites" data-tip="Favorites">
          <Icon name="star" size={16} />
        </button>
        <span aria-hidden="true" className={styles.railSep} />
        {providers.map((p) => {
          const name = providerName(p);
          return (
            <button key={p.id} {...tab(p.id)} aria-label={name} data-tip={name}>
              {hasLogo(p) ? (
                <ProviderLogo provider={p} size={16} />
              ) : (
                // Two providers without a bundled logo would look the same here.
                <span aria-hidden="true" className={styles.initial}>
                  {name.charAt(0).toUpperCase()}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {more && <SetUp />}
    </div>
  );
}

/** Not in a dialog: Settings can't open over one. Nor outside the router (tests). */
function SetUp() {
  const inDialog = usePickerInDialog();
  const router = useRouter({ warn: false });
  return router && !inDialog ? <SetUpButton /> : null;
}

function SetUpButton() {
  const nav = useSettingsNav();
  const close = usePickerClose();
  return (
    <button
      type="button"
      className={`${styles.tab} ${styles.setUp}`}
      aria-label="Set up more providers"
      data-tip="Set up more providers"
      onClick={() => {
        close();
        nav.open("providers");
      }}
    >
      <Icon name="plus" size={14} />
    </button>
  );
}
