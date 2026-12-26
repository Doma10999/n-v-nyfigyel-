const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const vm=require('node:vm');
const fs=require('node:fs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const source=fs.readFileSync('push-client.js','utf8').replace(/^import[^\n]+\n/,'');
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(setImmediate);};
function setup({permission='default',remember=false,saved=false,keyMatches=true}={}){
 const elements={},events={},docEvents={},records=new Map(),storage=new Map(),trace=[],requests=[];
 for(const id of ['pushToggle','pushTest','pushRepair','pushStatus','pushTopics'])elements[id]={hidden:false,disabled:false,textContent:'',dataset:{},listeners:{},addEventListener(type,fn){this.listeners[type]=fn;}};
 const inputs=['soil','battery','air'].map(topic=>({dataset:{topic},checked:true,addEventListener(){}}));elements.pushTopics.querySelectorAll=()=>inputs;
 const key=Uint8Array.from({length:65},(_,i)=>i===0?4:i), publicKey=Buffer.from(key).toString('base64url');
 let sequence=0,subscription=null,writeFailure=false,unsubscribeFailure=false;
 function makeSubscription(matches=true){const endpoint='https://fcm.googleapis.com/fcm/send/mock-'+(++sequence);return {endpoint,expirationTime:null,options:{applicationServerKey:matches?key.buffer:new Uint8Array(65).buffer},toJSON:()=>({endpoint,keys:{p256dh:'B'.repeat(87),auth:'A'.repeat(22)}}),async unsubscribe(){trace.push('unsubscribe');if(unsubscribeFailure)return false;subscription=null;return true;}};}
 if(remember||saved){subscription=makeSubscription(keyMatches);if(remember)storage.set('noveny-v2-push-device',JSON.stringify({uid:'owner',id:hash(subscription.endpoint)}));if(saved)records.set('v2/users/owner/pushSubscriptions/'+hash(subscription.endpoint),{...subscription.toJSON(),expiresAt:0});}
 records.set('v2/users/owner/pushSubscriptions/other-device',{endpoint:'tablet-record'});
 const worker={active:true,pushManager:{async getSubscription(){return subscription;},async subscribe(){trace.push('subscribe');subscription=makeSubscription();return subscription;}}};
 const notification={get permission(){return permission;},async requestPermission(){trace.push('permission');permission='granted';return permission;}};
 const user={uid:'owner',async getIdToken(force){trace.push(force?'refreshed-token':'token');return 'mock-user-token';}};
 const snapshot=value=>({exists:()=>value!=null,val:()=>value});
 const window={Notification:notification,PushManager:function(){},__auth:{currentUser:user},__db:{},__ref:(_,path)=>path,__get:async path=>snapshot(records.get(path)),__set:async(path,value)=>{trace.push('save');if(writeFailure)throw Object.assign(Error('rejected'),{code:'PERMISSION_DENIED'});if(value===null)records.delete(path);else records.set(path,JSON.parse(JSON.stringify(value)));},__update:async()=>{},addEventListener:(name,fn)=>events[name]=fn};
 const responses=[];
 const context={window,document:{hidden:false,getElementById:id=>elements[id],addEventListener:(name,fn)=>docEvents[name]=fn},navigator:{onLine:true,serviceWorker:{getRegistration:async()=>worker,ready:Promise.resolve(worker)}},Notification:notification,Uint8Array,localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},atob,AbortSignal,setTimeout,sha256:async value=>hash(value),fetch:async(url,options)=>{if(url.endsWith('push-key'))return Response.json({key:publicKey});requests.push(JSON.parse(options.body));return new Response(null,{status:responses.shift()||204});}};
 vm.runInNewContext(source,context);
 return{elements,events,records,storage,trace,requests,responses,click:id=>elements[id].listeners.click(),loseSubscription:()=>subscription=null,failWrites:()=>writeFailure=true,failUnsubscribe:()=>unsubscribeFailure=true};
}

test('new phone requests permission from the tap and only reports enabled after server save',async()=>{
 const f=setup();await settle();assert.equal(f.elements.pushTest.hidden,true);
 await f.click('pushToggle');assert.ok(f.trace.indexOf('permission')<f.trace.indexOf('subscribe'));
 assert.equal(f.elements.pushStatus.dataset.state,'subscribed');assert.equal(f.elements.pushTest.hidden,false);
 assert.equal(f.records.size,2);assert.ok(f.records.has('v2/users/owner/pushSubscriptions/other-device'));
});
test('granted OS permission without an opt-in record is clearly shown as unsubscribed',async()=>{
 const f=setup({permission:'granted'});await settle();assert.match(f.elements.pushStatus.textContent,/nincs feliratkozva/);
 assert.equal(f.elements.pushTest.hidden,true);assert.equal(f.trace.includes('subscribe'),false);
 await f.click('pushRepair');assert.equal(f.elements.pushTest.hidden,false);assert.equal(f.records.size,2);
});
test('a remembered opted-in phone automatically repairs a missing server record',async()=>{
 const f=setup({permission:'granted',remember:true});await settle();
 assert.equal(f.elements.pushTest.hidden,false);assert.equal(f.records.size,2);
 assert.equal(f.trace.includes('unsubscribe'),false);
 f.records.forEach((value,path)=>{if(path.endsWith('other-device'))return;f.records.delete(path);});
 f.events.focus();await settle();assert.equal(f.records.size,2);
});
test('expired test subscription renews only this phone, retries once and preserves the tablet',async()=>{
 const f=setup({permission:'granted',remember:true,saved:true});await settle();f.responses.push(410,204);
 await f.click('pushTest');assert.equal(f.requests.length,2);assert.notEqual(f.requests[0].id,f.requests[1].id);
 assert.ok(f.records.has('v2/users/owner/pushSubscriptions/other-device'));assert.equal(f.records.size,2);
 assert.equal(f.elements.pushStatus.dataset.state,'test-accepted');assert.match(f.elements.pushStatus.textContent,/átvette/);
});
test('permission denial and failed saves do not claim a working phone registration',async()=>{
 const denied=setup({permission:'denied'});await settle();assert.equal(denied.elements.pushToggle.hidden,true);assert.match(denied.elements.pushStatus.textContent,/Engedélyezd/);
 const rejected=setup({permission:'granted'});await settle();rejected.failWrites();await rejected.click('pushToggle');
 assert.equal(rejected.elements.pushTest.hidden,true);assert.match(rejected.elements.pushStatus.textContent,/nem sikerült a fiókodhoz menteni/);
 assert.equal(rejected.elements.pushToggle.disabled,false);assert.equal(rejected.records.size,1);
});
test('failed unsubscribe cannot silently replace an active phone registration',async()=>{
 const f=setup({permission:'granted',remember:true,saved:true});await settle();f.failUnsubscribe();await f.click('pushRepair');
 assert.equal(f.trace.includes('subscribe'),false);assert.equal(f.records.size,2);assert.equal(f.elements.pushRepair.disabled,false);
});
test('revoked login on the test retries with a fresh token and gives a useful failure',async()=>{
 const f=setup({permission:'granted',remember:true,saved:true});await settle();f.responses.push(403,403);
 await f.click('pushTest');assert.ok(f.trace.includes('refreshed-token'));assert.match(f.elements.pushStatus.textContent,/Jelentkezz be újra/);
 assert.equal(f.records.size,2);
});
