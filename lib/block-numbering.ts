import { isReadingBlock, type Manuscript } from "./manuscript";
import type { DocState } from "./types";

/** Body ordinals are a view of source order, never an interpretation of stable
 * block IDs. Masthead fields and source-only metadata do not consume a number.
 * Build this before chapter/search/revision filtering so every view agrees. */
export function blockDisplayNumbers(
  paper: Pick<Manuscript, "blocks">,
  state?: Pick<DocState, "blocks"> & Partial<Pick<DocState, "baseline">>,
) {
  const numbers = new Map<string, number>();
  for (const block of paper.blocks) {
    if (["title", "author"].includes(block.type) ||
        !isReadingBlock(block, state?.blocks[block.id], state?.baseline?.[block.id])) continue;
    numbers.set(block.id, numbers.size + 1);
  }
  return numbers;
}

export function formatBlockNumber(number: number | undefined) {
  return number === undefined ? undefined : String(number).padStart(2, "0");
}
