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
import { Message, ScreenHeader } from "../ui";

export interface SettingsProps {
  backend: Backend;
  clock: () => number;
  version: string;
  onPairAnother: () => void;
  /** This browser's token, as it is when a revoke starts. */
  token: () => string | undefined;
  /** After this browser unpaired itself, with the token it unpaired. */
  onUnpairedSelf: (token: string | undefined) => void;
}

type Devices = { kind: "loading" } | { kind: "loaded"; devices: Device[] } | { kind: "error"; message: string };

const KINDS: Record<string, string> = { "watch-app": "Watch app", "web-app": "Web app" };

export function Settings({ backend, clock, version, token, onPairAnother, onUnpairedSelf }: SettingsProps) {
  const [devices, setDevices] = useState<Devices>({ kind: "loading" });
  const [confirming, setConfirming] = useState<string | undefined>();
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

  async function unpair(device: Device) {
    setBusy(true);
    setError(undefined);
    const revoking = token();
    try {
      await backend.revoke(device.id);
      setConfirming(undefined);
      if (device.current === true) {
        onUnpairedSelf(revoking);
        return;
      }
    } catch (problem) {
      setError(explain(problem, "revoke"));
    }
    setBusy(false);
    await load();
  }

  const nowMs = clock();
  const list = devices.kind === "loaded" ? devices.devices : [];

  return (
    <section class="screen" aria-labelledby="settings-title">
      <ScreenHeader id="settings-title" title="Settings" />
      <div class="stack">
        <h2 class="section">Paired devices</h2>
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
                {confirming === device.id ? (
                  <div class="confirm" role="group" aria-label={`Unpair ${device.label}?`}>
                    <span>{consequence(device, list.length)}</span>
                    <div class="actions">
                      <button
                        type="button"
                        class="primary danger"
                        disabled={busy}
                        onClick={() => void unpair(device)}
                      >
                        Unpair
                      </button>
                      <button
                        type="button"
                        class="secondary"
                        disabled={busy}
                        onClick={() => {
                          setConfirming(undefined);
                        }}
                      >
                        Keep
                      </button>
                    </div>
                  </div>
                ) : (
                  <div class="actions">
                    <button
                      type="button"
                      class="secondary"
                      disabled={busy}
                      onClick={() => {
                        setConfirming(device.id);
                      }}
                      aria-label={`Unpair ${device.label}`}
                    >
                      Unpair
                    </button>
                  </div>
                )}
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
export function consequence(device: Device, devices: number): string {
  if (devices <= 1) return "This is the last paired device: unpairing it deletes your trips with it.";
  if (device.current === true) return "This browser forgets its pairing, and needs a code from a watch to pair again.";
  if (device.kind === "watch-app") return "The watch stops showing trips until it is paired again.";
  return "That device can no longer plan or follow trips until it is paired again.";
}
