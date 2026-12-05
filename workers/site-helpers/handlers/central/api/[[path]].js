// Staff pages and the Drawing Catalog's Ask Central reach the Central Worker only through the Pages service binding
// CENTRAL (the Worker's workers.dev address is not used). A caller that carries neither the staff session cookie nor a
// bearer session is answered here, without calling the Worker (round 3, 2026-12-04), except for the login itself and
// the browser's CORS preflight.
const PRIVATE={'cache-control':'no-store','x-robots-tag':'noindex, nofollow'};
// The Drawing Catalog's LAN pages call from their own origin (LIBRARY_ORIGINS in workers/central/index.mjs); the 401
// answered here carries the same CORS headers the Worker sends, so the page can read it and show its sign-in form.
const LIBRARY_ORIGINS=['http://192.168.68.57:8457','http://127.0.0.1:4420','http://localhost:4420'];
// Round 4: only our own domain reaches the Worker, and a session counts as present only in the Worker's token shape
// (makeSession in workers/central/index.mjs: base64url claims, a dot, a 43-character base64url HMAC), so an invented
// cookie or bearer value costs no Worker request.
export const HOSTS=['dolphincentrifuge.com','www.dolphincentrifuge.com'];
export const SESSION_SHAPE=/^[A-Za-z0-9_-]{20,400}\.[A-Za-z0-9_-]{43}$/;
// The login lock key for a caller's address (round 4 follow-up, 2026-12-05): IPv4 as is, an IPv4-mapped IPv6 address
// as its IPv4, any other IPv6 address as its /64 (one home or office line holds a whole /64, so 20 wrong passwords
// across it lock it). Anything unparsable gives '' and the Worker then uses a random key, never a shared one.
const IPV4=/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
export function clientKey(value){
 const ip=String(value||'').trim().toLowerCase().replace(/%.*$/,'');
 if(IPV4.test(ip))return ip;
 if(!ip.includes(':')||!/^[0-9a-f:.]+$/.test(ip))return '';
 let text=ip;const v4=/(\d+\.\d+\.\d+\.\d+)$/.exec(text);
 if(v4){if(!IPV4.test(v4[1]))return '';const b=v4[1].split('.').map(Number);text=text.slice(0,-v4[1].length)+((b[0]<<8)|b[1]).toString(16)+':'+((b[2]<<8)|b[3]).toString(16);}
 const halves=text.split('::');if(halves.length>2)return '';
 const part=s=>s===''?[]:s.split(':');const head=part(halves[0]),tail=halves.length===2?part(halves[1]):[];
 if(![...head,...tail].every(g=>/^[0-9a-f]{1,4}$/.test(g)))return '';
 const missing=8-head.length-tail.length;if(halves.length===2?missing<1:missing!==0)return '';
 const groups=[...head,...Array(halves.length===2?missing:0).fill('0'),...tail].map(g=>parseInt(g,16));
 if(groups.slice(0,5).every(g=>g===0)&&groups[5]===0xffff)return [groups[6]>>8,groups[6]&255,groups[7]>>8,groups[7]&255].join('.');
 return groups.slice(0,4).map(g=>g.toString(16)).join(':')+'::/64';
}
const cors=origin=>LIBRARY_ORIGINS.includes(origin)?{'access-control-allow-origin':origin,'access-control-allow-headers':'content-type, authorization','access-control-allow-methods':'GET, POST','access-control-max-age':'600','vary':'origin'}:{};
export async function onRequest(context){
 const url=new URL(context.request.url),path=url.pathname+url.search,method=context.request.method;
 if(!HOSTS.includes(url.hostname))return Response.json({error:'Not found'},{status:404,headers:{...PRIVATE,'x-central-route':'function'}});
 const signed=(context.request.headers.get('cookie')||'').split(';').some(x=>{x=x.trim();return x.startsWith('central_session=')&&SESSION_SHAPE.test(x.slice(16));})||SESSION_SHAPE.test((/^Bearer (\S+)$/.exec(context.request.headers.get('authorization')||'')||[])[1]||'');
 if(!signed&&url.pathname!=='/central/api/login'&&method!=='OPTIONS')return Response.json({error:'Sign in with the Dolphin staff password.',signIn:true},{status:401,headers:{...PRIVATE,...cors(context.request.headers.get('origin')),'x-central-route':'function'}});
 const central=context.env&&context.env.CENTRAL&&typeof context.env.CENTRAL.fetch==='function'?context.env.CENTRAL:null;
 if(!central)return Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503,headers:{...PRIVATE,'x-central-route':'none'}});
 const headers=new Headers();
 for(const name of ['content-type','cookie','origin','authorization','access-control-request-method','access-control-request-headers']){const v=context.request.headers.get(name);if(v)headers.set(name,v);}
 // The Worker counts wrong passwords per caller by this header: always the caller's own address, never a value the caller sent.
 headers.set('x-central-client',clientKey(context.request.headers.get('cf-connecting-ip')));
 headers.set('x-dolphin-via','site-helpers');
 const request=new Request('https://dolphin-central.internal'+path,{method,headers,body:['GET','HEAD','OPTIONS'].includes(method)?undefined:await context.request.arrayBuffer(),redirect:'manual'});
 let response;
 try{response=await central.fetch(request);}catch{response=Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503});}
 const result=new Response(response.body,response);
 for(const [k,v] of Object.entries(PRIVATE))result.headers.set(k,v);
 result.headers.set('x-central-route','binding');
 return result;
}
