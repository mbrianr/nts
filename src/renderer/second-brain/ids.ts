/** Small identifier and formatting helpers shared by the knowledge workspace. */

let counter = 0;

/** Time-ordered id that also works on file:// where crypto.randomUUID may be absent. */
export function uid(prefix = "id"): string {
  counter = (counter + 1) % 1679616;
  const time = Date.now().toString(36);
  const random = Math.floor(Math.random() * 0x100000000).toString(36);
  return `${prefix}_${time}${counter.toString(36)}${random}`;
}

/** Deterministic 32-bit hash (FNV-1a) rendered as base36; used for provenance. */
export function hashText(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function timeAgo(timestamp: number): string {
  if (!timestamp) return "never";
  const diff = Date.now() - timestamp;
  if (diff < 45_000) return "just now";
  if (diff < 90_000) return "a minute ago";
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  if (diff < 7 * 86_400_000) return `${Math.round(diff / 86_400_000)} d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
