import { diffChars } from "diff";
import { sliceRuns } from "./change-authors.mjs";
import type { ActorIdentity, ChangeAuthor, ChangeRun, ChangeTracking, Content, DocState, Lang } from "./types";

const length = (runs: ChangeRun[]) => runs.reduce((sum, run) => sum + run.length, 0);
function compact(runs: ChangeRun[]) {
  const result: ChangeRun[] = [];
  for (const run of runs) {
    if (!run.length) continue;
    const last = result.at(-1);
    if (last && last.id === run.id && last.from + last.length === run.from && JSON.stringify(last.by) === JSON.stringify(run.by)) last.length += run.length;
    else result.push({ ...run });
  }
  return result;
}
export function advanceTracking(before: string, after: string, previous: ChangeTracking, by?: ChangeAuthor): ChangeTracking {
  let prefix=0;while(prefix<before.length&&prefix<after.length&&before[prefix]===after[prefix])prefix++;
  let suffix=0;while(suffix<before.length-prefix&&suffix<after.length-prefix&&before[before.length-1-suffix]===after[after.length-1-suffix])suffix++;
  const oldMiddle=before.slice(prefix,before.length-suffix),newMiddle=after.slice(prefix,after.length-suffix);
  const runs: ChangeRun[] = sliceRuns(previous.runs,0,prefix), deleted=[...previous.deleted];let position=prefix;
  const changes=diffChars(oldMiddle,newMiddle,{timeout:200}) || [{value:oldMiddle,removed:true},{value:newMiddle,added:true}];
  for(const part of changes){
    if(part.added){runs.push({id:crypto.randomUUID(),from:0,length:part.value.length,by});continue;}
    const current=sliceRuns(previous.runs,position,position+part.value.length);position+=part.value.length;
    if(part.removed)deleted.push(...current.map(run=>({...run,by})));else runs.push(...current);
  }
  runs.push(...sliceRuns(previous.runs,before.length-suffix,before.length));
  return {runs:compact(runs),deleted:compact(deleted)};
}
function baselineTracking(content: Content, lang: Lang, key: string) {
  content.changeTracking ||= {};
  let track=content.changeTracking[lang];
  if(!track || length(track.runs)!==content[lang].length) track={runs:content[lang]?[{id:key,from:0,length:content[lang].length}]:[],deleted:[]};
  content.changeTracking[lang]=track;return track;
}
export type TrackedChange = {id:string;lang:Lang;before:string;after:string;previous:ChangeTracking;current:ChangeTracking};
export function trackChanges(before: DocState, after: DocState, identity: ActorIdentity, at: string, operationId?:string, onChange?:(change:TrackedChange)=>void) {
  const by: ChangeAuthor={userId:identity.userId,username:identity.username,at,...(identity.provider?{provider:identity.provider}:{}),...(operationId?{operationId}:{})};
  for(const [id,current] of Object.entries(after.blocks)){
    const old=before.blocks[id], base=after.baseline[id];
    if(!base)continue;
    for(const lang of ["en","zh"] as Lang[]){
      const oldText=old?.[lang]||"",next=current[lang];if(oldText===next)continue;
      const baseTrack=baselineTracking(base,lang,`legacy:${after.workspaceId}:${id}:${lang}:${before.checkpoint.id}`);
      let previous=old?.changeTracking?.[lang];
      if(!previous||length(previous.runs)!==oldText.length)previous=advanceTracking(base[lang],oldText,baseTrack);
      current.changeTracking ||= {};
      current.changeTracking[lang]=advanceTracking(oldText,next,previous,by);
      onChange?.({id,lang,before:oldText,after:next,previous,current:current.changeTracking[lang]!});
    }
  }
  for(const [id,old] of Object.entries(before.blocks)){
    if(after.blocks[id]||!after.removedBlocks?.[id])continue;
    const removed=after.removedBlocks[id];removed.deletionTracking ||= {};
    for(const lang of ["en","zh"] as Lang[]){
      const base=removed.baseline,baseTrack=baselineTracking(base,lang,`legacy:${after.workspaceId}:${id}:${lang}:${before.checkpoint.id}`);
      let previous=old.changeTracking?.[lang];
      if(!previous||length(previous.runs)!==old[lang].length)previous=advanceTracking(base[lang],old[lang],baseTrack);
      removed.deletionTracking[lang]=advanceTracking(old[lang],"",previous,by);
      onChange?.({id,lang,before:old[lang],after:"",previous,current:removed.deletionTracking[lang]!});
    }
  }
}

export function trackSourceDraft(base:string,before:string,after:string,previous:{base:ChangeTracking;current:ChangeTracking}|undefined,identity:ActorIdentity,at:string,operationId:string){
  const baseTrack=previous?.base || {runs:base?[{id:crypto.randomUUID(),from:0,length:base.length}]:[],deleted:[]};
  const old=previous?.current && length(previous.current.runs)===before.length ? previous.current : advanceTracking(base,before,baseTrack);
  const author:ChangeAuthor={userId:identity.userId,username:identity.username,at,operationId,...(identity.provider?{provider:identity.provider}:{})};
  return {base:baseTrack,current:advanceTracking(before,after,old,author)};
}
