/**
 * Pair a watch: enter the code the watch app shows (`docs/api.md`, *Pairing*).
 *
 * Unpaired, this browser becomes the first device of a new user and gets its own token; it names
 * itself, so that the device list and the watch can tell it apart. Paired, the watch joins this
 * browser's user (Settings, *Pair another watch*).
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Backend, Redeemed } from "../backend";
import { explain } from "../errors";
import { checkLabel, CODE_LENGTH, guessLabel, LABEL_MAX, normalizeCode } from "../pairing";
import { Message, ScreenHeader } from "../ui";

export interface PairProps {
  backend: Backend;
  /** Whether this browser already holds a token. */
  paired: boolean;
  onPaired: (answer: Redeemed) => void | Promise<void>;
  onCancel?: () => void;
  userAgent?: string;
}

export function Pair({ backend, paired, onPaired, onCancel, userAgent = navigator.userAgent }: PairProps) {
  const [code, setCode] = useState("");
  const [label, setLabel] = useState(() => guessLabel(userAgent));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // Which field the error is about, marked invalid and focused; none for a failure of the call.
  const [field, setField] = useState<"code" | "label" | undefined>();
  const codeInput = useRef<HTMLInputElement>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (field === "code") codeInput.current?.focus();
    if (field === "label") labelInput.current?.focus();
  }, [field, error]);

  const fail = (message: string, about: "code" | "label" | undefined) => {
    setError(message);
    setField(about);
  };

  async function submit(event: Event) {
    event.preventDefault();
    if (busy) return;
    const normalized = normalizeCode(code);
    if (normalized === undefined) {
      fail(
        `A code is ${String(CODE_LENGTH)} characters, letters and digits, without 0, 1, I, L, O or U. Check it on the watch.`,
        "code",
      );
      return;
    }
    let name: string | undefined;
    try {
      name = paired ? undefined : checkLabel(label);
    } catch (problem) {
      fail(problem instanceof Error ? problem.message : String(problem), "label");
      return;
    }
    setBusy(true);
    setError(undefined);
    setField(undefined);
    try {
      const answer = await backend.redeem(normalized, name);
      await onPaired(answer);
    } catch (problem) {
      fail(explain(problem, "redeem"), undefined);
      setBusy(false);
    }
  }

  return (
    <section class="screen" aria-labelledby="pair-title">
      <ScreenHeader id="pair-title" title={paired ? "Pair another watch" : "Pair a watch"} />
      <div class="stack">
        {!paired && <p class="lead">Plan a trip here, and follow it on your Garmin watch.</p>}
        <ol class="steps">
          <li>Open Jazda on the watch. It shows a pairing code of {CODE_LENGTH} letters and digits.</li>
          <li>Enter the code here within 5 minutes.</li>
          <li>The watch finishes pairing by itself a few seconds later.</li>
        </ol>
        <form class="stack" onSubmit={(event) => void submit(event)} noValidate>
          <label class="field">
            <span>Code from the watch</span>
            <input
              class="code"
              name="code"
              ref={codeInput}
              aria-invalid={field === "code" ? true : undefined}
              value={code}
              onInput={(event) => {
                setCode(event.currentTarget.value);
              }}
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              enterkeyhint="go"
              maxLength={12}
              required
              aria-describedby={error === undefined || field === "label" ? undefined : "pair-error"}
            />
          </label>
          {!paired && (
            <label class="field">
              <span>Name of this browser</span>
              <input
                name="label"
                ref={labelInput}
                aria-invalid={field === "label" ? true : undefined}
                aria-describedby={field === "label" ? "pair-error" : undefined}
                value={label}
                onInput={(event) => {
                  setLabel(event.currentTarget.value);
                }}
                autocomplete="off"
                maxLength={LABEL_MAX}
              />
              <small>Shown in the list of devices, and on the watch.</small>
            </label>
          )}
          {error !== undefined && (
            <div id="pair-error">
              <Message tone="bad">{error}</Message>
            </div>
          )}
          <button type="submit" class="primary" disabled={busy}>
            {busy ? "Pairing…" : "Pair"}
          </button>
          {onCancel !== undefined && (
            <button type="button" class="secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
