// When the laptop agent next calls the Central Worker (owner orders 2026-12-04, Cloudflare's 100,000 requests a day).
// Local mode, healthy: one claim every 6 seconds for 5 minutes after start, a job or a claim that returned work, then
// one every 60 seconds while idle (round 4: about 1,440 claims, 2,880 requests through Function and Worker, a day).
// Cloud mode, healthy: every 10 minutes (the Worker answers; 144 requests a day). After a failed call: 12 s, 24 s,
// 48 s ... doubling up to 10 minutes, back to normal on the first success. Without the back-off a failing Worker took
// a call every 6 seconds, about 15,800 requests a day.
export const POLL_MS=6000,IDLE_POLL_MS=60000,IDLE_AFTER_MS=5*60000,CLOUD_CHECK_MS=10*60000,MAX_RETRY_MS=10*60000;

export function checkSchedule(now=Date.now){
 let failures=0,nextAt=0,workAt=now();
 return {
  due:()=>now()>=nextAt,
  healthy:()=>failures===0,
  failures:()=>failures,
  succeeded(cloud,work=false){failures=0;if(work)workAt=now();nextAt=cloud?now()+CLOUD_CHECK_MS:now()-workAt<IDLE_AFTER_MS?0:now()+IDLE_POLL_MS;},
  failed(){failures++;const wait=Math.min(POLL_MS*2**failures,MAX_RETRY_MS);nextAt=now()+wait;return wait;}
 };
}
