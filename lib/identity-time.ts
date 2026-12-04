export function formatIdentityTime(value: string, now = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const delta = Math.round((today.getTime() - day.getTime()) / 86400000);
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (delta === 0) return "Today " + time;
  if (delta === 1) return "Yesterday " + time;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + " · " + time;
}

export function attributionTime(value?: string, blockUpdatedAt?: string, now = new Date()) {
  const edited = formatIdentityTime(value || "", now);
  if (edited) return { text: edited, dateTime: value, source: "edit" };
  const updated = formatIdentityTime(blockUpdatedAt || "", now);
  if (updated) return { text: "Block updated " + updated, dateTime: blockUpdatedAt, source: "block" };
  return { text: "Time not recorded", source: "unavailable" };
}
