"use client";
import { memo } from "react";
import { CharacterMark } from "@aora-bot/react";
import type { BotState } from "../lib/agent-bot";

export default memo(function AgentBot({ state, paused, seed }: { state: BotState; paused: boolean; seed: string }) {
  return <span className="agent-bot-mark" aria-hidden="true">
    <CharacterMark shape="mochi" color={state === "idle" ? "cream" : "ivory"} variant="neon"
      state={state} face="capsule" sizePx={48} paused={paused} followPointer={!paused} autoPause seed={seed} />
  </span>;
});
