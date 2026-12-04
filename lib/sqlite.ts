import {getDatabase} from '../server/database.mjs';
class Statement{
 constructor(public sql:string,public values:any[]=[]){}
 bind(...values:any[]){return new Statement(this.sql,values);}
 async first<T=any>():Promise<T|null>{return (getDatabase().prepare(this.sql).get(...this.values) as T)||null;}
 async all<T=any>(){return {results:getDatabase().prepare(this.sql).all(...this.values) as T[]};}
 execute(){const result=getDatabase().prepare(this.sql).run(...this.values);return {meta:{changes:Number(result.changes)}};}
 async run(){return this.execute();}
}
export function database(){return {
 prepare:(sql:string)=>new Statement(sql),
 batch:async(statements:Statement[],guard?:()=>void)=>{const db=getDatabase();db.exec('BEGIN IMMEDIATE');try{guard?.();const results=statements.map(s=>s.execute());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}
};}
