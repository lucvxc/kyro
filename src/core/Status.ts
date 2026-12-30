export type DeviceStatus = "android" | "ios" | "vr";

let selected: DeviceStatus | undefined;

const deviceNames: Record<DeviceStatus, string> = {
  android: "Discord Android",
  ios: "Discord iOS",
  vr: "Discord VR",
};

export function isDeviceStatus(value: unknown): value is DeviceStatus {
  return typeof value === "string" && Object.hasOwn(deviceNames, value);
}

export function status(device: DeviceStatus = "android"): void {
  selected = device;
}

export function deviceProperties(
  device = selected,
): { os: string; browser: string; device: string } | undefined {
  if (!device) return undefined;
  const name = deviceNames[device];
  return { os: device, browser: name, device: name };
}

export type PresenceStatus = "online" | "idle" | "dnd" | "offline";
export type ActivityType =
  "playing" | "streaming" | "listening" | "watching" | "competing" | "custom";

export interface PresenceActivity {
  type: ActivityType;
  name?: string;
  state?: string;
  url?: string;
}

export interface PresenceInput {
  status?: PresenceStatus;
  activity?: PresenceActivity;
}

export interface PresenceConfig {
  status?: PresenceStatus | DeviceStatus;
  activity?: PresenceActivity;
}

const activityNumbers: Record<Exclude<ActivityType, "custom">, number> = {
  playing: 0,
  streaming: 1,
  listening: 2,
  watching: 3,
  competing: 5,
};

export function activity(
  type: ActivityType,
  name?: string,
  options?: { state?: string; url?: string },
): PresenceActivity {
  return { type, name, ...options };
}

export function presence(input: PresenceInput): {
  status: PresenceStatus;
  activities: unknown[];
} {
  return {
    status: input.status ?? "online",
    activities: input.activity ? [payload(input.activity)] : [],
  };
}

function payload({ type, name, state, url }: PresenceActivity): object {
  const extra = { ...(state ? { state } : {}), ...(url ? { url } : {}) };
  return type === "custom"
    ? { type: 4, name: state ?? "Custom Status", ...extra }
    : { type: activityNumbers[type], name: name ?? state ?? "", ...extra };
}
