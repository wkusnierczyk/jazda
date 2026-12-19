/** Small pieces the screens share. The look is `styles.css`; these carry no style of their own. */
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { clock, delayMinutes } from "./format";
import type { TimePair } from "./model";

/** A screen's title bar, with something on its right (the data's age, on Trip). */
export function ScreenHeader({ id, title, children }: { id: string; title: string; children?: ComponentChildren }) {
  return (
    <header class="bar">
      <h1 id={id} tabIndex={-1}>
        {title}
      </h1>
      {children}
    </header>
  );
}

export type Tone = "ok" | "warn" | "bad" | "info";

/** A message for the user: `role="alert"` for a failure, `status` otherwise. */
export function Message({ tone, children, onDismiss }: { tone: Tone; children: ComponentChildren; onDismiss?: () => void }) {
  return (
    <div class={`message ${tone}`} role={tone === "bad" ? "alert" : "status"}>
      <div class="message-text">{children}</div>
      {onDismiss !== undefined && (
        <button type="button" class="link" onClick={onDismiss} aria-label="Dismiss">
          Dismiss
        </button>
      )}
    </div>
  );
}

/**
 * A time from a `[planned, expected]` pair, Swiss time: the expected one, with the planned one
 * struck through before it when they differ by a minute or more. `live` false shows the planned
 * one alone (no live data: the expected equals it anyway).
 */
export function Time({ pair, live = true }: { pair: TimePair; live?: boolean }) {
  const late = live ? delayMinutes(pair[0], pair[1]) : 0;
  if (late === 0) return <span class="time">{clock(pair[0])}</span>;
  return (
    <span class="time">
      <s class="planned" aria-hidden="true">
        {clock(pair[0])}
      </s>{" "}
      <span class="visually-hidden">planned {clock(pair[0])}, now </span>
      <span class={late > 0 ? "late" : "early"}>{clock(pair[1])}</span>
    </span>
  );
}

/** A platform in a line of text: ` · Pl 7`, or nothing when unknown. */
export function platform(pl: string | undefined): string {
  return pl === undefined ? "" : ` · Pl ${pl}`;
}

/**
 * An action that asks first: a button that opens a confirmation in its place, saying what the
 * action does, with the action and *Keep*. Focus moves to *Keep* as it opens and back to the button
 * as it closes, so a keyboard or a screen reader keeps its place. `before` are other buttons shown
 * beside the first one while the confirmation is closed.
 */
export function Confirmable({
  label,
  name,
  question,
  confirm,
  busy,
  onConfirm,
  danger = false,
  before,
}: {
  label: string;
  /** The button's accessible name, naming what it acts on. */
  name: string;
  question: string;
  confirm: string;
  busy: boolean;
  onConfirm: () => void;
  danger?: boolean;
  before?: ComponentChildren;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  useEffect(() => {
    if (toggled.current) (open ? keep : trigger).current?.focus();
  }, [open]);
  const toggle = (value: boolean) => {
    toggled.current = true;
    setOpen(value);
  };
  if (open) {
    return (
      <div class="confirm" role="group" aria-label={`${name}?`}>
        <span>{question}</span>
        <div class="actions">
          {/* aria-disabled, not disabled, while busy: a disabled button drops the focus it holds. */}
          <button
            type="button"
            class="primary danger"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) onConfirm();
            }}
          >
            {confirm}
          </button>
          <button
            type="button"
            class="secondary"
            ref={keep}
            aria-disabled={busy}
            onClick={() => {
              if (!busy) toggle(false);
            }}
          >
            Keep
          </button>
        </div>
      </div>
    );
  }
  return (
    <div class="actions">
      {before}
      <button
        type="button"
        class={danger ? "secondary danger" : "secondary"}
        ref={trigger}
        disabled={busy}
        aria-label={name}
        onClick={() => {
          toggle(true);
        }}
      >
        {label}
      </button>
    </div>
  );
}
