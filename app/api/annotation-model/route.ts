import { sessionFromRequest } from "../../../server/auth.mjs";
import { correctHistoricalAnnotationModel, annotationModelTarget, AppError } from "../../../lib/repository";
import { workspaceFromRequest } from "../../../lib/workspaces";
import { checkOrigin, errorResponse, json } from "../../../lib/http";
export async function POST(req:Request){
 try{
  checkOrigin(req);const session=sessionFromRequest(req);if(!session)throw new AppError(401,"请先登录");
  const input=await req.json();
  if(typeof input.versionId!=="string"||typeof input.commentId!=="string"||typeof input.modelProvider!=="string"||!Number.isInteger(input.expectedRevision))throw new AppError(400,"参数无效");
  return json(await correctHistoricalAnnotationModel(workspaceFromRequest(req),input.versionId,input.commentId,input.modelProvider,session.userId,input.expectedRevision,annotationModelTarget(input.modelTarget)));
 }catch(error){return errorResponse(error);}
}
