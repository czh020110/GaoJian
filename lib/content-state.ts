import { visibleSource } from "./latex";
import type { Content, Lang } from "./types";

export function hasContentChanges(content: Content, baseline: Content) {
  return visibleSource(content.en) !== visibleSource(baseline.en)
    || visibleSource(content.zh) !== visibleSource(baseline.zh);
}

export function contentSync(content: Content, baseline: Content): Content["sync"] {
  // A deliberate alignment remains valid until the next actual text change.
  if (content.sync === "aligned") return "aligned";
  if (baseline.sync === "aligned" && !hasContentChanges(content, baseline)) return "aligned";
  const aligned = content.alignment || baseline.alignment ||
    (baseline.sync === "aligned" ? baseline : undefined);
  if (aligned) {
    const en = content.en !== aligned.en, zh = content.zh !== aligned.zh;
    if (!en && !zh) return "aligned";
    if (!zh) return "en-updated";
    if (!en) return "zh-pending";
  } else if (!hasContentChanges(content, baseline)) {
    return baseline.sync;
  }
  return content.sync;
}

/** Shared by optimistic browser edits and persisted/manual/MCP edits. */
export function editContent(content: Content, baseline: Content, lang: Lang, value: string) {
  content.sync = contentSync(content, baseline);
  if (content[lang] === value) return false;
  if (content.sync === "aligned")
    content.alignment = { en: content.en, zh: content.zh };
  content[lang] = value;
  content.sync = lang === "zh" ? "zh-pending" : "en-updated";
  content.sync = contentSync(content, baseline);
  return true;
}

export function alignContent(content: Content) {
  content.sync = "aligned";
  content.alignment = { en: content.en, zh: content.zh };
}
