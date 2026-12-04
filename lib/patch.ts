import type { Content, Lang, TextPatch } from "./types";

export class PatchError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Validate every range against the original text before producing any changes. */
export function applyTextPatches(
  blocks: Record<string, Content>,
  patches: TextPatch[],
) {
  if (!Array.isArray(patches) || !patches.length || patches.length > 100)
    throw new PatchError(400, "一次补丁需要包含 1 至 100 处修改");

  const groups = new Map<
    string,
    {
      blockId: string;
      lang: Lang;
      original: string;
      edits: { start: number; end: number; text: string }[];
    }
  >();
  for (const patch of patches) {
    if (
      !patch ||
      typeof patch.block_id !== "string" ||
      !Object.hasOwn(blocks, patch.block_id) ||
      !["en", "zh"].includes(patch.language) ||
      typeof patch.old_text !== "string" ||
      patch.old_text.length > 160000 ||
      typeof patch.new_text !== "string" ||
      patch.new_text.length > 160000
    )
      throw new PatchError(400, "补丁格式无效，新增文字需要包含一段原文作为定位上下文");

    const original = blocks[patch.block_id][patch.language];
    if (!patch.old_text && original)
      throw new PatchError(400, "新增文字需要包含一段原文作为定位上下文");
    const start = original.indexOf(patch.old_text);
    if (start < 0)
      throw new PatchError(409, `区块 ${patch.block_id} 的原文不匹配，请重新读取后生成补丁`);
    if (patch.old_text && original.indexOf(patch.old_text, start + 1) >= 0)
      throw new PatchError(409, `区块 ${patch.block_id} 的定位文字重复，请增加上下文`);

    const key = JSON.stringify([patch.block_id, patch.language]);
    let group = groups.get(key);
    if (!group) {
      group = {
        blockId: patch.block_id,
        lang: patch.language,
        original,
        edits: [],
      };
      groups.set(key, group);
    }
    group.edits.push({
      start,
      end: start + patch.old_text.length,
      text: patch.new_text,
    });
  }

  return [...groups.values()].map((group) => {
    const edits = group.edits.sort((a, b) => a.start - b.start);
    for (let i = 1; i < edits.length; i++)
      if (edits[i].start < edits[i - 1].end || edits[i].start === edits[i - 1].start)
        throw new PatchError(409, `区块 ${group.blockId} 的补丁范围重叠，请合并后重试`);

    let value = group.original;
    for (const edit of edits.toReversed())
      value = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
    if (value.length > 160000)
      throw new PatchError(400, `区块 ${group.blockId} 的修改结果超过长度限制`);
    return { blockId: group.blockId, lang: group.lang, value };
  });
}
