import {workspaceFromRequest} from '../../../lib/workspaces';
import {mutate,AppError} from '../../../lib/repository';
import {json,errorResponse,checkOrigin} from '../../../lib/http';
import {sessionFromRequest} from '../../../server/auth.mjs';
import {requireAction} from '../../../server/collaboration.mjs';
import type {Action,AnnotationReplyReceipt,AnnotationVisibilityReceipt,ParagraphRestoreReceipt} from '../../../lib/types';
export async function POST(req:Request){try{
 checkOrigin(req);const session=sessionFromRequest(req);if(!session)throw new AppError(401,'请先登录');
 const workspace=workspaceFromRequest(req),action:Action=await req.json();
 requireAction(session.userId,workspace,action);
 const result=await mutate(action,session.username,workspace,{userId:session.userId,username:session.username,origin:'human'});
 // A retry that spans other changes still needs the full synchronized state.
 if(action.expectedRevision!==undefined&&result.revision===action.expectedRevision+1&&result.state.recentOps.at(-1)===action.id){
   const params=new URL(req.url).searchParams;
   if(action.kind==='annotation_reply'&&params.get('reply')==='1'){
     const comment=result.state.comments.find(item=>item.id===action.commentId),reply=comment?.replies?.at(-1);
     if(comment&&reply?.id===action.id){
       const receipt:AnnotationReplyReceipt={revision:result.revision,updatedAt:result.updatedAt,commentId:comment.id,reply};
       return json(receipt);
     }
   }
   if((action.kind==='annotation_delete'||action.kind==='annotation_restore')&&params.get('visibility')==='1'&&!result.seed){
     const comment=result.state.comments.find(item=>item.id===action.commentId);
     if(comment){
       const {id,updatedAt,deletedAt,deletedBy}=comment;
       const receipt:AnnotationVisibilityReceipt={revision:result.revision,updatedAt:result.updatedAt,comment:{id,updatedAt,deletedAt,deletedBy}};
       return json(receipt);
     }
   }
   if(action.kind==='revert'&&params.get('revert')==='1'&&!result.seed&&action.blockId&&Object.hasOwn(result.state.blocks,action.blockId)){
     const {revision,updatedAt,state}=result,blockId=action.blockId;
     const content=state.blocks[blockId],baseline=state.baseline[blockId];
     if(baseline){
       const receipt:ParagraphRestoreReceipt={revision,updatedAt,blockId,content,baseline,structureId:state.structureId,sourceConflicts:state.sourceConflicts};
       return json(receipt);
     }
   }
 }
 return json(result);
 }catch(e){return errorResponse(e);}}
