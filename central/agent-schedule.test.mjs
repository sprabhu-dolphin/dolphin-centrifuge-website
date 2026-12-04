import test from 'node:test';
import assert from 'node:assert/strict';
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
 s.succeeded(false);assert.equal(s.due(),true,'local mode, healthy: the next 6-second tick');assert.equal(s.healthy(),true);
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
