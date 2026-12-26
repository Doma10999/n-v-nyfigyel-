const {test}=require('node:test');const assert=require('node:assert/strict');
const modulePromise=import('data:text/javascript;base64,'+Buffer.from(require('node:fs').readFileSync('measurement-status.js')).toString('base64'));
const now=1800000000000,hour=3600000;
function card(timestamp,condition='high'){
 const classes=new Set(),nodes={};for(const selector of ['[data-last-update]','.gauge-caption small','.care-state > span','.care-value','.measurement-guidance'])nodes[selector]={dataset:{},textContent:'',classList:{toggle(){}}};
 nodes['[data-last-update]'].dataset.timestamp=String(timestamp);nodes['.measurement-guidance'].querySelector=()=>nodes.hint;
 nodes.hint={textContent:''};return{dataset:{level:'85',condition,lastSeen:String(timestamp)},classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}},querySelector:key=>nodes[key],nodes,classes};
}
test('six-hour boundary and invalid clocks have explicit freshness states',async()=>{
 const {measurementFreshness}=await modulePromise;
 assert.equal(measurementFreshness(now-6*hour,now).state,'fresh');assert.equal(measurementFreshness(now-6*hour-1,now).state,'stale');
 for(const value of [0,undefined,NaN,'invalid'])assert.equal(measurementFreshness(value,now).state,'missing');
 assert.equal(measurementFreshness(now+6*60000,now).state,'invalid');
});
test('old high soil reading retains the value but never asserts a current soil condition',async()=>{
 const {refreshMeasurementStatus}=await modulePromise;const c=card(now-25*24*hour);refreshMeasurementStatus(c,now);
 assert.equal(c.dataset.level,'85');assert.equal(c.classes.has('needs-attention'),false);assert.equal(c.classes.has('measurement-stale'),true);
 assert.equal(c.nodes['.care-value'].textContent,'Aktuális állapot nem ismert');assert.equal(c.nodes['.gauge-caption small'].textContent,'Régi mérés');
 assert.match(c.nodes['[data-last-update]'].textContent,/25 napja/);assert.match(c.nodes.hint.textContent,/tápellátást/);
});
test('a new timestamp restores the current assessment even if the percent is unchanged',async()=>{
 const {refreshMeasurementStatus}=await modulePromise;const c=card(now-10*hour);refreshMeasurementStatus(c,now);
 c.nodes['[data-last-update]'].dataset.timestamp=String(now);refreshMeasurementStatus(c,now);
 assert.equal(c.nodes['.care-value'].textContent,'Magas talajnedvesség');assert.equal(c.classes.has('needs-attention'),true);assert.equal(c.classes.has('measurement-stale'),false);
 assert.equal(c.nodes['.measurement-guidance'].hidden,true);
});
test('a recent connection with an old measurement is distinguished from a disconnected pot',async()=>{
 const {refreshMeasurementStatus}=await modulePromise;const c=card(now-10*hour);c.dataset.lastSeen=String(now);refreshMeasurementStatus(c,now);
 assert.match(c.nodes.hint.textContent,/nemrég kapcsolódott/);
 c.dataset.level='unknown';c.nodes['[data-last-update]'].dataset.timestamp='0';refreshMeasurementStatus(c,now);
 assert.equal(c.nodes['.care-value'].textContent,'Mérésre vár');
});
