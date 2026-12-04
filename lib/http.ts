import {AppError} from './repository';
export const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export function errorResponse(e:unknown){const err=e as AppError;return json({error:err.message||'请求失败',...(err.extra as object||{})},err.status||500);}
export function checkOrigin(req:Request){const origin=req.headers.get('origin');if(origin&&origin!==(process.env.APP_ORIGIN||((req.headers.get('x-forwarded-proto')||new URL(req.url).protocol.slice(0,-1))+'://'+req.headers.get('host'))))throw new AppError(403,'不允许跨站修改');}
