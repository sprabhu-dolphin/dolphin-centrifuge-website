import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {checkSchedule,POLL_MS,CLOUD_CHECK_MS,MAX_RETRY_MS} from './agent-schedule.mjs';

// The agent's 6-second timer against a Worker that fails or answers, on a fake clock.
function day({fails,cloud=true,hours=24}){
 let now=0,calls=0;const s=checkSchedule(()=>now);
 for(;now<hours*3600000;now+=POLL_MS){if(!s.due())continue;calls++;if(fails(now))s.failed();else s.succeeded(cloud);}
 return calls;
}

test('after a failed call the wait doubles from 12 s up to 10 minutes and is reset by a success',()=>{
 let now=0;const s=checkSchedule(()=>now),waits=[];
 for(let i=0;i<9;i++)waits.push(s.failed());
 assert.deepEqual(waits.map(w=>w/1000),[12,24,48,96,192,384,600,600,600]);
 now+=599999;assert.equal(s.due(),false);now+=1;assert.equal(s.due(),true);
 s.succeeded(false,true);assert.equal(s.due(),true,'local mode, just after work: the next 6-second tick');assert.equal(s.healthy(),true);
 assert.equal(s.failed(),12000,'the back-off starts again from the beginning');
 s.succeeded(true);now+=CLOUD_CHECK_MS-1;assert.equal(s.due(),false);now+=1;assert.equal(s.due(),true);
 assert.equal(MAX_RETRY_MS,600000);
});

test('a day of a failing Worker costs about 150 requests instead of 14,400',()=>{
 const failing=day({fails:()=>true});assert.ok(failing<=152,'failing day: '+failing);
 assert.ok(day({fails:()=>true,cloud:false})<=152,'failing before cloud mode was ever reached');
 assert.ok(day({fails:()=>false})<=145,'healthy cloud day: 144');
 // An hour-long outage in the middle of a cloud day, then back to every 10 minutes.
 const outage=day({fails:t=>t>=10*3600000&&t<11*3600000});assert.ok(outage<=150,'outage day: '+outage);
});

// Round 4 (C4): local mode makes one claim per poll and drops to one a minute after 5 minutes without work.
test('an idle local-mode computer costs under 3,000 requests a day (each claim is a Function and a Worker request)',()=>{
 const claims=day({fails:()=>false,cloud:false});assert.ok(claims*2<3000,'idle local day: '+claims*2+' requests');
 let now=0;const s=checkSchedule(()=>now);s.succeeded(false);assert.equal(s.due(),true,'fast for the first 5 minutes');
 now=5*60000;s.succeeded(false);assert.equal(s.due(),false);now+=59999;assert.equal(s.due(),false);now+=1;assert.equal(s.due(),true,'idle: once a minute');
 s.succeeded(false,true);assert.equal(s.due(),true,'a job brings back the 6-second poll');
 now+=5*60000-1;s.succeeded(false);assert.equal(s.due(),true);now+=1;s.succeeded(false);assert.equal(s.due(),false,'idle again 5 minutes after the job');
});
test('the agent makes one claim per poll',async()=>{
 const {readFile}=await import('node:fs/promises');const src=await readFile(new URL('./agent.mjs',import.meta.url),'utf8');
 const body=src.slice(src.indexOf('async function poll()'),src.indexOf('async function collectFeedback'));
 assert.equal(body.match(/rpc\('claim'/g).length,1);
});
// The Worker config lives in the website repo; the desk copy of this test has nothing to read and skips.
test('production runs in cloud mode: wrangler.jsonc sets CLOUD_ENABLED "true"',{skip:!existsSync(new URL('../workers/central/wrangler.jsonc',import.meta.url))},async()=>{
 const {readFile}=await import('node:fs/promises');
 assert.match(await readFile(new URL('../workers/central/wrangler.jsonc',import.meta.url),'utf8'),/"CLOUD_ENABLED"\s*:\s*"true"/);
});
