/**
 * A stop, found by name: the user types a name and presses Enter (or Find), and picks one of the
 * stops the backend lists. It searches once a name has been entered, never on each character
 * typed, since each search is a call to open data (`docs/architecture.md`, *The caching rule*).
 */
import { useState } from "preact/hooks";
import type { Backend } from "../backend";
import { explain } from "../errors";
import type { StopMatch } from "../model";
import { Message } from "../ui";

export interface StopFieldProps {
  backend: Backend;
  /** `From` or `To`. */
  label: string;
  name: string;
  value: StopMatch | undefined;
  onChange: (stop: StopMatch | undefined) => void;
}

type Search =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "found"; query: string; stops: StopMatch[] }
  | { kind: "error"; message: string };

export function StopField({ backend, label, name, value, onChange }: StopFieldProps) {
  const [text, setText] = useState(value?.name ?? "");
  const [search, setSearch] = useState<Search>({ kind: "idle" });
  const listId = `${name}-stops`;

  async function find(event: Event) {
    event.preventDefault();
    const query = text.trim();
    if (query.length < 2) {
      setSearch({ kind: "error", message: "Type at least 2 letters of the stop's name." });
      return;
    }
    if (value?.name === query) return;
    setSearch({ kind: "searching" });
    try {
      const stops = await backend.searchStops(query);
      setSearch({ kind: "found", query, stops });
    } catch (error) {
      setSearch({ kind: "error", message: explain(error, "stops") });
    }
  }

  function pick(stop: StopMatch) {
    setText(stop.name);
    setSearch({ kind: "idle" });
    onChange(stop);
  }

  return (
    <form class="stop-field" onSubmit={(event) => void find(event)} role="search" aria-label={label} noValidate>
      <div class="field">
        <label for={`${name}-stop`}>{label}</label>
        <div class="input-row">
          <input
            id={`${name}-stop`}
            name={name}
            value={text}
            onInput={(event) => {
              setText(event.currentTarget.value);
              if (value !== undefined) onChange(undefined);
            }}
            placeholder="Stop or station"
            autocomplete="off"
            enterkeyhint="search"
            maxLength={64}
            aria-controls={search.kind === "found" ? listId : undefined}
            data-chosen={value === undefined ? undefined : "true"}
          />
          <button
            type="submit"
            class="secondary find"
            disabled={search.kind === "searching"}
            aria-label={`Find stops for ${label}`}
          >
            {search.kind === "searching" ? "…" : "Find"}
          </button>
        </div>
      </div>
      {search.kind === "error" && <Message tone="bad">{search.message}</Message>}
      {search.kind === "found" &&
        (search.stops.length === 0 ? (
          <Message tone="info">No stop matches {`“${search.query}”`}. Try another spelling.</Message>
        ) : (
          <ul class="choices" id={listId} aria-label={`Stops matching ${search.query}`}>
            {search.stops.map((stop) => (
              <li key={stop.ref}>
                <button
                  type="button"
                  onClick={() => {
                    pick(stop);
                  }}
                >
                  {stop.name}
                </button>
              </li>
            ))}
          </ul>
        ))}
    </form>
  );
}
