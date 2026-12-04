// When the laptop agent next calls the Central Worker (owner orders 2026-12-04, Cloudflare's 100,000 requests a day).
// Local mode, healthy: every 6 seconds (the agent answers questions itself). Cloud mode, healthy: every 10 minutes
// (the Worker answers; 144 requests a day). After a failed call: 12 s, 24 s, 48 s ... doubling up to 10 minutes,
// back to normal on the first success. Without the back-off a failing Worker took a call every 6 seconds, about
// 15,800 requests a day.
export const POLL_MS=6000,CLOUD_CHECK_MS=10*60000,MAX_RETRY_MS=10*60000;

export function checkSchedule(now=Date.now){
 let failures=0,nextAt=0;
 return {
  due:()=>now()>=nextAt,
  healthy:()=>failures===0,
  failures:()=>failures,
  succeeded(cloud){failures=0;nextAt=cloud?now()+CLOUD_CHECK_MS:0;},
  failed(){failures++;const wait=Math.min(POLL_MS*2**failures,MAX_RETRY_MS);nextAt=now()+wait;return wait;}
 };
}
