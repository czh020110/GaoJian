import {diffChars} from "diff";
import {sliceRuns} from "./change-authors.mjs";
import type {ChangeAuthor,ChangeRun,ChangeTracking,SourceDraft} from "./types";
import type {TrackedChange} from "./change-tracking";

type Span={length:number;by?:ChangeAuthor};
function spans(track:ChangeTracking|undefined,start:number,size:number,deletedFrom?:ChangeTracking):Span[]{
 if(!size)return [];
 const total=track?.runs.reduce((sum,run)=>sum+run.length,0)||0;
 const end=start+size,lo=Math.max(0,start),hi=Math.min(total,end),result:Span[]=[];
 if(start<0)result.push({length:Math.min(size,-start)});
 if(lo<hi)for(const run of sliceRuns(track!.runs,lo,hi) as ChangeRun[]){
  if(!deletedFrom){result.push({length:run.length,by:run.by});continue;}
  const pieces=deletedFrom.deleted.filter(item=>item.id===run.id&&item.from<run.from+run.length&&item.from+item.length>run.from).sort((a,b)=>a.from-b.from);
  let cursor=run.from;
  for(const item of pieces){
   const a=Math.max(cursor,item.from),b=Math.min(run.from+run.length,item.from+item.length);
   if(a>cursor)result.push({length:a-cursor});
   if(b>a){result.push({length:b-a,by:item.by});cursor=b;}
  }
  if(cursor<run.from+run.length)result.push({length:run.from+run.length-cursor});
 }
 const covered=result.reduce((sum,part)=>sum+part.length,0);
 if(covered<size)result.push({length:size-covered});
 return result;
}
function splitByAuthors(runs:ChangeRun[],authors:Span[]):ChangeRun[]{
 const result:ChangeRun[]=[];let i=0,offset=0;
 for(const run of runs){let used=0;while(used<run.length){
  const author=authors[i],amount=Math.min(run.length-used,author?author.length-offset:run.length-used);
  if(amount<=0){i++;offset=0;continue;}
  result.push({...run,from:run.from+used,length:amount,by:author?.by});used+=amount;offset+=amount;
  if(author&&offset>=author.length){i++;offset=0;}
 }}
 return result;
}
/** Map edits made in a shared source draft back to the actual block ranges. */
export function attributeAppliedDraft(change:TrackedChange,draft:SourceDraft,oldOffset:number|undefined,newOffset:number|undefined,operationId:string){
 if(change.lang!=="en")return;
 const tracking=draft.changeTracking;
 const nextRuns:ChangeRun[]=[];let position=0;
 for(const run of change.current.runs){
  if(run.by?.operationId===operationId){
   const authors=newOffset===undefined?[]:spans(tracking?.current,newOffset+position,run.length);
   nextRuns.push(...splitByAuthors([run],authors));
  }else nextRuns.push(run);
  position+=run.length;
 }
 change.current.runs=nextRuns;
 const changes=diffChars(change.before,change.after,{timeout:200})||[{value:change.before,removed:true},{value:change.after,added:true}];
 let oldPosition=0;const deleted=[...change.previous.deleted];
 for(const part of changes){
  if(part.added)continue;
  const end=oldPosition+part.value.length;
  if(part.removed){
   const pieces=sliceRuns(change.previous.runs,oldPosition,end) as ChangeRun[];
   const authors=oldOffset===undefined?[]:spans(tracking?.base,oldOffset+oldPosition,part.value.length,tracking?.current);
   deleted.push(...splitByAuthors(pieces,authors));
  }
  oldPosition=end;
 }
 change.current.deleted=deleted;
}
