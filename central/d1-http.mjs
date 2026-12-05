// Cloudflare D1's HTTP query route for the knowledge database, shared by publish-knowledge.mjs and
// export-knowledge-search.mjs. Each call is one POST; an interrupted call is retried up to three more times, a refused
// one (4xx other than 429) is not. The result is D1's own: one entry per statement, each with meta.rows_read/rows_written.
export const ACCOUNT='b421c569a13f32171251c80aa3c491a0',DATABASE='fc438771-53ef-4ea6-b9d2-a1927fe9ba68';
export function d1Http({account=ACCOUNT,database=DATABASE,token=()=>process.env.CLOUDFLARE_API_TOKEN,fetch=globalThis.fetch,wait=ms=>new Promise(r=>setTimeout(r,ms)),log=console.log}={}){
 const endpoint=`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`;
 return async function cloudQuery(sql,params=[]){
  if(Array.isArray(sql))sql=sql.join(';');
  for(let attempt=0;attempt<4;attempt++){
   try{const r=await fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+token(),'content-type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(90000)});const j=await r.json();if(!r.ok||!j.success||j.result?.some(x=>x.success===false)){const error=new Error('Cloud query failed: HTTP '+r.status+' codes '+(j.errors||[]).map(e=>e.code).join(','));error.permanent=r.status<500&&r.status!==429;throw error;}return j.result;
   }catch(error){if(error.permanent||attempt===3)throw error;log('Retrying interrupted cloud batch');await wait(2000*(attempt+1));}
  }
 };
}
// The whole account's D1 rows for the UTC day so far, from Cloudflare's analytics (every database, every caller).
export async function accountRows(account=ACCOUNT){
 const day=new Date().toISOString().slice(0,10);
 const query='query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){d1AnalyticsAdaptiveGroups(limit:100,filter:{date:$d}){sum{rowsRead rowsWritten}}}}}';
 const r=await fetch('https://api.cloudflare.com/client/v4/graphql',{method:'POST',headers:{authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN,'content-type':'application/json'},body:JSON.stringify({query,variables:{a:account,d:day}}),signal:AbortSignal.timeout(30000)});
 const j=await r.json().catch(()=>null),groups=j?.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups;
 if(!r.ok||j?.errors?.length||!Array.isArray(groups))throw new Error('Cloudflare analytics did not answer (HTTP '+r.status+')');
 return groups.reduce((t,g)=>({read:t.read+(g.sum.rowsRead||0),written:t.written+(g.sum.rowsWritten||0)}),{read:0,written:0});
}
