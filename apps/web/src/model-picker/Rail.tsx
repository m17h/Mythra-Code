// The model picker's left rail: Favorites, then the providers as the engine reports them. A provider
// that can't be used now is dimmed but opens, so its pane can say why.
import { type Provider, unavailable } from "../composer/binding.ts";
import { hasLogo, ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { Icon } from "../ui/Icon.tsx";
import styles from "./ModelPicker.module.css";

export const FAVORITES = "favorites";

export function Rail({
  providers,
  view,
  searching,
  panelId,
  onView,
}: {
  providers: readonly Provider[];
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
    <div role="tablist" aria-label="Providers" aria-orientation="vertical" className={styles.rail}>
      <button {...tab(FAVORITES)} aria-label="Favorites" data-tip="Favorites">
        <Icon name="star" size={16} />
      </button>
      <span aria-hidden="true" className={styles.railSep} />
      {providers.map((p) => {
        const name = providerName(p);
        const why = unavailable(p);
        const text = why ? `${name}: ${why}` : name;
        return (
          <button
            key={p.id}
            {...tab(p.id)}
            aria-label={text}
            data-tip={text}
            data-off={why ? "" : undefined}
          >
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
  );
}
