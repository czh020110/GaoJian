import {mutate} from '../../../lib/repository';
import {json,errorResponse,checkOrigin,workspaceRequest} from '../../../lib/http';
import {requireAction,requireWorkspace} from '../../../server/collaboration.mjs';
import {visibleDocument} from '../../../lib/workspace-visibility';
import type {Action,AnnotationReplyReceipt,AnnotationVisibilityReceipt,ParagraphRestoreReceipt} from '../../../lib/types';
export async function POST(req:Request){try{
 checkOrigin(req);
 const {session,workspaceId:workspace}=workspaceRequest(req),action:Action=await req.json();
 requireAction(session.userId,workspace,action);
 const committed=await mutate(action,session.username,workspace,{userId:session.userId,username:session.username,origin:'human'});
 const access=requireWorkspace(session.userId,workspace);
 const result=visibleDocument(committed,workspace,access);
 // A retry that spans other changes still needs the full synchronized state.
 const params=new URL(req.url).searchParams;
 if((access.owner||params.get('visibilityKey')===result.visibilityKey)&&action.expectedRevision!==undefined&&result.revision===action.expectedRevision+1&&result.state.recentOps.at(-1)===action.id){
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
