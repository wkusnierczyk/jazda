/**
 * Settings, in 0.1.0 the devices: every device paired with this browser's user, each with its
 * kind, when it paired and when it was last seen, and a way to unpair it (`docs/api.md`,
 * *Devices*); pairing another watch; and the versions. Walking pace (0.3.0) and alerts (0.2.0)
 * join here later.
 */
import { useCallback, useEffect, useState } from "preact/hooks";
import type { Backend } from "../backend";
import { explain } from "../errors";
import { ago, day } from "../format";
import type { Device } from "../model";
import { Confirmable, Message, ScreenHeader } from "../ui";

export interface SettingsProps {
  backend: Backend;
  clock: () => number;
  version: string;
  onPairAnother: () => void;
  /** This browser's token, as it is when a revoke starts. */
  token: () => string | undefined;
  /** After this browser unpaired itself, with the token it unpaired. */
  onUnpairedSelf: (token: string | undefined) => void;
  /**
   * A watch was just paired from here: it is listed once it has claimed its token, seconds later,
   * so the list is read again after these delays, in ms.
   */
  reloadAfter?: readonly number[];
}

type Devices = { kind: "loading" } | { kind: "loaded"; devices: Device[] } | { kind: "error"; message: string };

const KINDS: Record<string, string> = { "watch-app": "Watch app", "web-app": "Web app" };

export function Settings({
  backend,
  clock,
  version,
  token,
  onPairAnother,
  onUnpairedSelf,
  reloadAfter = [],
}: SettingsProps) {
  const [devices, setDevices] = useState<Devices>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [backendVersion, setBackendVersion] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      setDevices({ kind: "loaded", devices: await backend.devices() });
    } catch (problem) {
      setDevices({ kind: "error", message: explain(problem, "devices") });
    }
  }, [backend]);

  useEffect(() => {
    void load();
    backend.health().then(
      (health) => {
        setBackendVersion(health.version);
      },
      () => undefined,
    );
  }, [backend, load]);

  useEffect(() => {
    const timers = reloadAfter.map((ms) =>
      setTimeout(() => {
        void load();
      }, ms),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [reloadAfter, load]);

  async function unpair(device: Device) {
    setBusy(true);
    setError(undefined);
    const revoking = token();
    try {
      await backend.revoke(device.id);
      if (device.current === true) {
        onUnpairedSelf(revoking);
        return;
      }
    } catch (problem) {
      setError(explain(problem, "revoke"));
    }
    setBusy(false);
    await load();
    // The confirmation's button left with its device: keep the keyboard's place at the list.
    document.getElementById("devices-title")?.focus();
  }

  const nowMs = clock();
  const list = devices.kind === "loaded" ? devices.devices : [];

  return (
    <section class="screen" aria-labelledby="settings-title">
      <ScreenHeader id="settings-title" title="Settings" />
      <div class="stack">
        <h2 class="section" id="devices-title" tabIndex={-1}>
          Paired devices
        </h2>
        {devices.kind === "loading" && <p class="muted">Reading the devices{"…"}</p>}
        {devices.kind === "error" && <Message tone="bad">{devices.message}</Message>}
        {error !== undefined && <Message tone="bad">{error}</Message>}
        {devices.kind === "loaded" && (
          <ul class="cards" aria-label="Paired devices">
            {list.map((device) => (
              <li key={device.id} class="card device">
                <div class="row">
                  <strong>{device.label}</strong>
                  <span class="muted">{device.current === true ? "This browser" : (KINDS[device.kind] ?? device.kind)}</span>
                </div>
                <span class="detail">
                  {paired(device.createdAt, nowMs)}
                  {device.current !== true &&
                    (device.lastSeenAt === null
                      ? " · not seen since"
                      : ` · last seen ${ago(Math.max(0, (nowMs - Date.parse(device.lastSeenAt)) / 1000))}`)}
                </span>
                <Confirmable
                  label="Unpair"
                  name={`Unpair ${device.label}`}
                  question={consequence(device, list)}
                  confirm="Unpair"
                  busy={busy}
                  onConfirm={() => void unpair(device)}
                />
              </li>
            ))}
          </ul>
        )}
        <button type="button" class="secondary" onClick={onPairAnother}>
          Pair another watch
        </button>
        <h2 class="section">About</h2>
        <p class="muted">
          Jazda web {version}
          {backendVersion !== undefined && ` · server ${backendVersion}`}
        </p>
      </div>
    </section>
  );
}

/** `Paired today`, `Paired on Thu 12 Mar`. */
function paired(createdAt: string, nowMs: number): string {
  const when = day(Date.parse(createdAt) / 1000, nowMs);
  return when === "Today" ? "Paired today" : `Paired on ${when}`;
}

/** What unpairing a device does, said before it is done. */
export function consequence(device: Device, devices: readonly Device[]): string {
  if (devices.length <= 1) return "This is the last paired device: unpairing it deletes your trips with it.";
  if (device.current === true) {
    const companions = devices.filter((d) => d.kind === "web-app");
    if (companions.length <= 1) {
      return (
        "This browser is the only one that can plan for your watches: unpaired, it cannot reach them again. " +
        "Unpair the watches first; each then shows a new code to pair with."
      );
    }
    return "This browser forgets its pairing, and needs a code from a watch to pair again.";
  }
  if (device.kind === "watch-app") return "The watch stops showing trips until it is paired again.";
  return "That device can no longer plan or follow trips until it is paired again.";
}
