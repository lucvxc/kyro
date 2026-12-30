import type { Track } from "./Types.ts";

export function song(track: Track): string {
  const title = track.info.uri
    ? `[${track.info.title}](${track.info.uri})`
    : track.info.title;
  return `**${title}** by **${track.info.author}**`;
}

export function songLength(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1_000);
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor(seconds / 60) % 60;
  const parts = hours ? [hours, pad(minutes)] : [minutes];
  return [...parts, pad(seconds % 60)].join(":");
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
