export function sliceRuns(runs,start,end){
 const result=[];let offset=0;
 for(const run of runs){const a=Math.max(start,offset),b=Math.min(end,offset+run.length);if(a<b)result.push({...run,from:run.from+a-offset,length:b-a});offset+=run.length;if(offset>=end)break;}
 return result;
}
// Summarize contributors without changing the edit runs or their stored history.
export function uniqueChangeAuthors(authors){
 const result=new Map();
 for(const author of authors){
  const key=JSON.stringify([author.userId,author.provider||'']),previous=result.get(key);
  const at=Date.parse(author.at),previousAt=Date.parse(previous?.at);
  if(!previous||(Number.isFinite(at)&&(!Number.isFinite(previousAt)||at>previousAt)))result.set(key,author);
 }
 return [...result.values()];
}
export function changeAuthors(oldTrack,newTrack,kind,start,end,includeLegacyAi=true){
 const selected=kind==='add'?sliceRuns(newTrack?.runs||[],start,end):sliceRuns(oldTrack?.runs||[],start,end);
 const authors=[];let unknown=selected.reduce((sum,run)=>sum+run.length,0)<end-start;
 for(const run of selected){
  if(kind==='add'){if(run.by)authors.push(run.by);else unknown=true;continue;}
  const intervals=[];
  for(const deleted of newTrack?.deleted||[]){
   if(deleted.id!==run.id)continue;
   const a=Math.max(run.from,deleted.from),b=Math.min(run.from+run.length,deleted.from+deleted.length);
   if(a>=b)continue;if(deleted.by)authors.push(deleted.by);else unknown=true;intervals.push([a,b]);
  }
  intervals.sort((a,b)=>a[0]-b[0]);let covered=run.from;
  for(const [a,b] of intervals){if(a>covered)break;covered=Math.max(covered,b);}
  if(covered<run.from+run.length)unknown=true;
 }
 // Before provenance tracking existed, this workspace had a single author and
 // the recorded edits were made through the ChatGPT agent. Keep those legacy
 // spans attributable to the current owner while preserving the provider/avatar
 // distinction used by newer edits.
 if(unknown&&includeLegacyAi)authors.push({userId:'1',username:'ChatGPT',provider:'ChatGPT',at:''});
 return uniqueChangeAuthors(authors);
}
