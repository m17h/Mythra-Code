import { cloneElement, isValidElement, useId, useRef, type InputHTMLAttributes, type ReactElement, type ReactNode, type Ref, type TextareaHTMLAttributes } from "react";
import { CircleAlert, Search, X } from "lucide-react";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";

/**
 * Text fields (02 P9.3): 28px (md) or 32px (lg), 6px radius, --surface-field
 * with a 1px control border. Focus is the field language: accent border plus
 * a 3px soft ring. `invalid` paints the danger border and ring. Read-only
 * fields are transparent with selectable text.
 */
export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  size?: "md" | "lg";
  /** Leading 14px icon (indents the text to 28px). */
  icon?: IconComponent;
  /** Trailing node inside the field (a unit, a small IconButton). */
  trailing?: ReactNode;
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
};

export function Input({ size = "md", icon: Lead, trailing, invalid, className, ref, ...rest }: InputProps) {
  return (
    <span className={cx("ui-field", `ui-field-${size}`, Lead && "has-icon", trailing != null && "has-trailing", invalid && "is-invalid", rest.disabled && "is-disabled", rest.readOnly && "is-readonly", className)}>
      {Lead && <Lead size={14} aria-hidden="true" className="ui-field-icon" />}
      <input ref={ref} className="ui-field-input" aria-invalid={invalid || undefined} {...rest} />
      {trailing != null && <span className="ui-field-trailing">{trailing}</span>}
    </span>
  );
}

export type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean; ref?: Ref<HTMLTextAreaElement> };

/** Multi-line field: min 3 rows, vertical resize only, same states as Input. */
export function TextArea({ invalid, className, rows = 3, ref, ...rest }: TextAreaProps) {
  return <textarea ref={ref} rows={rows} className={cx("ui-textarea", invalid && "is-invalid", className)} aria-invalid={invalid || undefined} {...rest} />;
}

/**
 * Search field: leading search icon; a clear button while it has a value, or
 * a key hint while empty and unfocused. Escape clears, then blurs.
 */
export function SearchField({ value, onChange, placeholder = "Search", hint, size = "md", label, className, inputRef, onKeyDown, ...rest }: Omit<InputProps, "onChange" | "value" | "icon" | "trailing"> & {
  value: string;
  onChange: (value: string) => void;
  /** Key hint shown while empty ("⌘F"). */
  hint?: string;
  /** Accessible name (defaults to the placeholder). */
  label?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const local = useRef<HTMLInputElement | null>(null);
  const setRef = (node: HTMLInputElement | null) => {
    local.current = node;
    if (typeof inputRef === "function") inputRef(node);
    else if (inputRef) (inputRef as { current: HTMLInputElement | null }).current = node;
  };
  return (
    <Input
      {...rest}
      ref={setRef}
      size={size}
      type="search"
      icon={Search}
      value={value}
      placeholder={placeholder}
      aria-label={label ?? placeholder}
      className={cx("ui-search-field", className)}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (value) onChange("");
        else local.current?.blur();
      }}
      trailing={value
        ? <button type="button" className="ui-field-clear" aria-label="Clear search" onClick={() => { onChange(""); local.current?.focus(); }}><X size={14} aria-hidden="true" /></button>
        : hint ? <kbd className="ui-kbd ui-field-hint">{hint}</kbd> : undefined}
    />
  );
}

/**
 * Label above, help below, error replacing help (02 P9.3). Wires `id`,
 * `aria-describedby` and `aria-invalid` onto the single child control.
 */
export function Field({ label, help, error, children, className, required }: {
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  className?: string;
  children: ReactElement;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error || help;
  const child = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
      id: (children.props as Record<string, unknown>).id ?? id,
      "aria-describedby": note ? noteId : undefined,
      ...(error ? { invalid: true } : {}),
      ...(required ? { required: true } : {}),
    })
    : children;
  const controlId = isValidElement(children) ? ((children.props as Record<string, unknown>).id as string | undefined) ?? id : id;
  return (
    <div className={cx("ui-form-field", Boolean(error) && "is-invalid", className)}>
      {label && <label className="ui-form-label" htmlFor={controlId}>{label}</label>}
      {child}
      {note && <p id={noteId} className={error ? "ui-form-error" : "ui-form-help"} role={error ? "alert" : undefined}>
        {error && <CircleAlert size={14} aria-hidden="true" />}{note}
      </p>}
    </div>
  );
}
