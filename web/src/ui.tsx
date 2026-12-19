/** Small pieces the screens share. The look is `styles.css`; these carry no style of their own. */
import type { ComponentChildren } from "preact";
import { clock, delayMinutes } from "./format";
import type { TimePair } from "./model";

/** A screen's title bar, with something on its right (the data's age, on Trip). */
export function ScreenHeader({ id, title, children }: { id: string; title: string; children?: ComponentChildren }) {
  return (
    <header class="bar">
      <h1 id={id}>{title}</h1>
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
      <s class="planned" aria-label={`planned ${clock(pair[0])}`}>
        {clock(pair[0])}
      </s>{" "}
      <span class={late > 0 ? "late" : "early"}>{clock(pair[1])}</span>
    </span>
  );
}

/** A platform in a line of text: ` · Pl 7`, or nothing when unknown. */
export function platform(pl: string | undefined): string {
  return pl === undefined ? "" : ` · Pl ${pl}`;
}
