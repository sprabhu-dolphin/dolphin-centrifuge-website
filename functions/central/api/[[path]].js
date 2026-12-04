// Staff pages and the Drawing Catalog's Ask Central reach the Central Worker only through the Pages service binding
// CENTRAL (the Worker's workers.dev address is not used). A caller that carries neither the staff session cookie nor a
// bearer session is answered here, without calling the Worker (round 3, 2026-12-04), except for the login itself and
// the browser's CORS preflight.
const PRIVATE={'cache-control':'no-store','x-robots-tag':'noindex, nofollow'};
// The Drawing Catalog's LAN pages call from their own origin (LIBRARY_ORIGINS in workers/central/index.mjs); the 401
// answered here carries the same CORS headers the Worker sends, so the page can read it and show its sign-in form.
const LIBRARY_ORIGINS=['http://192.168.68.57:8457','http://127.0.0.1:4420','http://localhost:4420'];
const cors=origin=>LIBRARY_ORIGINS.includes(origin)?{'access-control-allow-origin':origin,'access-control-allow-headers':'content-type, authorization','access-control-allow-methods':'GET, POST','access-control-max-age':'600','vary':'origin'}:{};
export async function onRequest(context){
 const url=new URL(context.request.url),path=url.pathname+url.search,method=context.request.method;
 const signed=/(?:^|;\s*)central_session=/.test(context.request.headers.get('cookie')||'')||/^Bearer\s/.test(context.request.headers.get('authorization')||'');
 if(!signed&&url.pathname!=='/central/api/login'&&method!=='OPTIONS')return Response.json({error:'Sign in with the Dolphin staff password.',signIn:true},{status:401,headers:{...PRIVATE,...cors(context.request.headers.get('origin')),'x-central-route':'function'}});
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
