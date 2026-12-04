// Central's own share of the account's free daily D1 reads (owner order 2026-12-04, after the 2026-12-03 outage: "make
// sure this never ever happens again"). Every D1 query the Worker makes goes through meteredD1, which adds D1's own
// per-query counts (meta.rows_read, meta.rows_written) to today's total and refuses the next query once Central has read
// DAILY_ROWS_READ rows today. The day is the UTC day, so the share resets at 00:00 UTC (7 PM Eastern), with D1's own.
export const DAILY_ROWS_READ=1500000;
export const LIMIT_MESSAGE="Central has used its share of today's database reads and stops until 7 PM Eastern (00:00 UTC). Please ask again after that.";
export const usageKey=(now=Date.now())=>'d1-usage:'+new Date(now).toISOString().slice(0,10);

// The counter lives in the Durable Object's own storage (not D1), so counting costs no D1 rows.
export function storageMeter(storage){
 return {
  async today(){return (await storage.get(usageKey()))||{read:0,written:0,queries:0};},
  async add(read,written){
   const key=usageKey(),day=(await storage.get(key))||{read:0,written:0,queries:0,expiresAt:Date.parse(key.slice(9))+3*86400000};
   day.read+=read;day.written+=written;day.queries++;await storage.put(key,day);
  }
 };
}

// A D1 binding that checks the share before each query and records what D1 reports after it. first() runs as all(),
// because D1's first() does not return the row counts; it reads the same rows.
export function meteredD1(db,meter){
 if(!db)return db;
 const statement=(sql,args)=>{
  const exec=async method=>{
   if((await meter.today()).read>=DAILY_ROWS_READ)throw new Error('CENTRAL_DAILY_LIMIT');
   const prepared=args?db.prepare(sql).bind(...args):db.prepare(sql),result=await prepared[method]();
   await meter.add(Number(result?.meta?.rows_read)||0,Number(result?.meta?.rows_written)||0);return result;
  };
  return {bind:(...values)=>statement(sql,values),all:()=>exec('all'),run:()=>exec('run'),first:async()=>(await exec('all')).results?.[0]??null};
 };
 return {prepare:sql=>statement(sql,null)};
}
