// The laptop agent's address under our own domain: /central/agent/<op> goes to the Central Worker's /agent/<op>
// through the Pages service binding CENTRAL (public workers.dev address only while the binding is not set).
// The Worker itself checks the agent's bearer token; this only forwards it.
export async function onRequest(context){
 const url=new URL(context.request.url),op=url.pathname.replace(/^\/central\/agent\/?/,'');
 if(!/^[a-z-]{1,40}$/.test(op))return Response.json({error:'Not found'},{status:404,headers:{'cache-control':'no-store','x-robots-tag':'noindex, nofollow'}});
 const headers=new Headers();
 for(const name of ['content-type','authorization']){const v=context.request.headers.get(name);if(v)headers.set(name,v);}
 const request=new Request('https://dolphin-central.dolphin-centrifuge.workers.dev/agent/'+op+url.search,{method:context.request.method,headers,body:['GET','HEAD'].includes(context.request.method)?undefined:await context.request.arrayBuffer(),redirect:'manual'});
 const central=context.env&&context.env.CENTRAL&&typeof context.env.CENTRAL.fetch==='function'?context.env.CENTRAL:null;
 let response;
 try{response=central?await central.fetch(request):await fetch(request);}catch{response=Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503});}
 const result=new Response(response.body,response);
 result.headers.set('cache-control','no-store');
 result.headers.set('x-robots-tag','noindex, nofollow');
 result.headers.set('x-central-route',central?'binding':'public');
 return result;
}
