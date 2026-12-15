import { liveSource } from "./source-edit";
import { annotationCreator, annotationHandler } from "./annotation-identity";
import { commentOrigin } from "./comments";
import { revisionChangeBreakdown } from "./latex";
import { isReadingBlock, type Manuscript } from "./manuscript";
import type { Content, ContributorRole, DocState, VersionContributor, VersionSummary } from "./types";
import { isComparisonChanged } from "./version-comparison";

const empty = (): Content => ({ en: "", zh: "", sync: "en-updated" });
export function reviewComments(state: DocState) {
  return state.comments.filter(comment => !comment.deletedAt && !comment.archivedIn);
}
export function reviewRows(paper: Manuscript, state: DocState) {
  const rows = paper.blocks.map(block => ({
    block, content: state.blocks[block.id] || { ...empty(), en: block.en, zh: block.zh || "" },
    baseline: state.baseline[block.id] || empty(), removed: false,
  }));
  for (const item of Object.values(state.removedBlocks || {})) {
    if (!item.baseline.en && !item.baseline.zh) continue;
    rows.push({ block: item.block, content: { ...empty(), changeTracking: item.deletionTracking }, baseline: item.baseline, removed: true });
  }
  return rows.filter(row => isReadingBlock(row.block, row.content, row.baseline));
}
export function reviewSources(paper: Manuscript, state: DocState) {
  return {
    current: liveSource(paper, state).text,
    baseline: state.sourceBaseline?.tex ?? liveSource(paper, { blocks: state.baseline }).text,
    bib: paper.bib,
    baselineBib: state.sourceBaseline?.bib ?? paper.bib,
  };
}
export function reviewSummary(paper: Manuscript, state: DocState) {
  const comments = reviewComments(state), rows = reviewRows(paper, state);
  return {
    base: state.reviewBase,
    changed_blocks: rows.filter(isComparisonChanged).map(row => row.block.id),
    open_annotations: comments.filter(comment => !comment.resolvedAt).length,
    completed_annotations: comments.filter(comment => comment.resolvedAt).length,
  };
}

export function computeVersionSummary(paper: Manuscript, state: DocState, fallbackActor?: string): VersionSummary {
  const comments = reviewComments(state);
  const rows = reviewRows(paper, state);
  const available = state.reviewBase?.mode !== "unavailable";
  const changed = available ? rows.filter(isComparisonChanged) : [];
  const humans = new Map<string, VersionContributor>();
  const ais = new Map<string, VersionContributor>();
  const record = (identity: { origin: "human" | "ai"; userId?: string; username: string; provider?: string } | undefined, role: ContributorRole) => {
    if (!identity) return;
    if (identity.origin === "ai") {
      const key = identity.provider ? "provider:" + identity.provider : "ai:unknown";
      const existing = ais.get(key);
      if (existing) {
        if (!existing.roles.includes(role)) existing.roles.push(role);
        return;
      }
      ais.set(key, {
        origin: "ai",
        userId: identity.userId,
        username: identity.username || "AI",
        ...(identity.provider ? { provider: identity.provider } : {}),
        roles: [role],
      });
      return;
    }
    const key = identity.userId ? "user:" + identity.userId : "name:" + (identity.username || "Unknown");
    const existing = humans.get(key);
    if (existing) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
      return;
    }
    humans.set(key, {
      origin: "human",
      ...(identity.userId ? { userId: identity.userId } : {}),
      username: identity.username || "Unknown",
      roles: [role],
    });
  };
  let resolvedHuman = 0, resolvedAi = 0, openHuman = 0, openAi = 0;
  for (const comment of comments) {
    const creator = annotationCreator(comment);
    record(creator, "comment");
    const isAi = commentOrigin(comment) === "ai";
    if (comment.resolvedAt) {
      if (isAi) resolvedAi++; else resolvedHuman++;
      record(annotationHandler(comment), "resolve");
    } else if (isAi) openAi++; else openHuman++;
  }
  let changesHuman = 0, changesAi = 0;
  for (const row of changed) {
    for (const lang of ["en", "zh"] as const) {
      const breakdown = revisionChangeBreakdown(row.baseline[lang] || "", row.content[lang] || "", row.block.type, {
        base: row.baseline.changeTracking?.[lang],
        current: row.content.changeTracking?.[lang],
        humanAttributionOnly: state.humanAttributionOnly,
      });
      changesHuman += breakdown.human;
      changesAi += breakdown.ai;
      for (const author of breakdown.authors) {
        record({ userId: author.userId, username: author.username, origin: author.provider ? "ai" : "human", provider: author.provider }, "edit");
      }
    }
  }
  if (!humans.size && !ais.size && (paper.importedBy || paper.importedByUserId || fallbackActor)) {
    record({ origin: "human", userId: paper.importedByUserId || "1", username: paper.importedBy || fallbackActor || "导入" }, "edit");
  }
  return {
    resolvedHuman,
    resolvedAi,
    openHuman,
    openAi,
    changesHuman,
    changesAi,
    changedBlocks: changed.length,
    changesAvailable: available,
    // Order strictly: human contributors first, then stacked AI contributors.
    contributors: [...humans.values(), ...ais.values()],
  };
}
