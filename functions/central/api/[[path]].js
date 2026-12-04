// Staff pages reach the Central Worker through the Pages service binding CENTRAL; the public workers.dev address
// is only the fallback while the binding is not set on the Pages project.
export async function onRequest(context){
 const url=new URL(context.request.url),path=url.pathname+url.search;
 const headers=new Headers();
 for(const name of ['content-type','cookie','origin']){const v=context.request.headers.get(name);if(v)headers.set(name,v);}
 const request=new Request('https://dolphin-central.dolphin-centrifuge.workers.dev'+path,{method:context.request.method,headers,body:['GET','HEAD'].includes(context.request.method)?undefined:context.request.body,redirect:'manual'});
 const central=context.env&&context.env.CENTRAL&&typeof context.env.CENTRAL.fetch==='function'?context.env.CENTRAL:null;
 let response;
 try{response=central?await central.fetch(request):await fetch(request);}catch{response=Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503});}
 const result=new Response(response.body,response);
 result.headers.set('cache-control','no-store');
 result.headers.set('x-robots-tag','noindex, nofollow');
 result.headers.set('x-central-route',central?'binding':'public');
 return result;
}
