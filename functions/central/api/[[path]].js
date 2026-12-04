// Staff pages and the Drawing Catalog's Ask Central reach the Central Worker only through the Pages service binding
// CENTRAL (the Worker's workers.dev address is not used). A caller that carries neither the staff session cookie nor a
// bearer session is answered here, without calling the Worker (round 3, 2026-12-04), except for the login itself and
// the browser's CORS preflight.
const PRIVATE={'cache-control':'no-store','x-robots-tag':'noindex, nofollow'};
export async function onRequest(context){
 const url=new URL(context.request.url),path=url.pathname+url.search,method=context.request.method;
 const signed=/(?:^|;\s*)central_session=/.test(context.request.headers.get('cookie')||'')||/^Bearer\s/.test(context.request.headers.get('authorization')||'');
 if(!signed&&url.pathname!=='/central/api/login'&&method!=='OPTIONS')return Response.json({error:'Sign in with the Dolphin staff password.',signIn:true},{status:401,headers:{...PRIVATE,'x-central-route':'function'}});
 const central=context.env&&context.env.CENTRAL&&typeof context.env.CENTRAL.fetch==='function'?context.env.CENTRAL:null;
 if(!central)return Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503,headers:{...PRIVATE,'x-central-route':'none'}});
 const headers=new Headers();
 for(const name of ['content-type','cookie','origin','authorization','access-control-request-method','access-control-request-headers']){const v=context.request.headers.get(name);if(v)headers.set(name,v);}
 const request=new Request('https://dolphin-central.internal'+path,{method,headers,body:['GET','HEAD','OPTIONS'].includes(method)?undefined:await context.request.arrayBuffer(),redirect:'manual'});
 let response;
 try{response=await central.fetch(request);}catch{response=Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503});}
 const result=new Response(response.body,response);
 for(const [k,v] of Object.entries(PRIVATE))result.headers.set(k,v);
 result.headers.set('x-central-route','binding');
 return result;
}
