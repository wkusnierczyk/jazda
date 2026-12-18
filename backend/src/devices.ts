// What the backend counts as a device (docs/api.md, *Devices*). Each holds its
// own token. Kinds are added, never renamed, so a stored device always reads.

/** Devices that pair by showing a code. The watch face joins when #61 settles how it pairs. */
export const WATCH_KINDS = ["watch-app"] as const;
/** Devices that pair by entering a code. The Android app joins with its scaffold. */
export const COMPANION_KINDS = ["web-app"] as const;

export type WatchKind = (typeof WATCH_KINDS)[number];
export type CompanionKind = (typeof COMPANION_KINDS)[number];
export type DeviceKind = WatchKind | CompanionKind;

/** A device as the API shows it; times are ISO 8601 in UTC. */
export interface Device {
  id: string;
  kind: DeviceKind;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export function isWatchKind(value: unknown): value is WatchKind {
  return (WATCH_KINDS as readonly unknown[]).includes(value);
}

export function isCompanionKind(value: unknown): value is CompanionKind {
  return (COMPANION_KINDS as readonly unknown[]).includes(value);
}
