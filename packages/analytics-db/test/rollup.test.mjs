import assert from 'node:assert/strict';
import {fixture} from './fixture.mjs';
import test from 'node:test';
import {readAnalytics,replaceAnalyticsDay} from '../dist/index.js';

const day=86_400_000;
const jst=9*3_600_000;
const start=Math.floor((Date.now()+jst)/day)*day-10*day-jst;
const date=ms=>new Date(ms+jst).toISOString().slice(0,10);
const period={from:date(start),through:date(start)};
const id=n=>'01940000-0000-7000-8000-'+String(n).padStart(12,'0');
const snapshot=(samples,options={})=>({
  date:date(start),observedAt:start+day,coverage:'complete',samples,
  allowedReferrerDomains:['site.test'],...options,
});
const point=({at=start,weight=1,link=1,alias=2,bot='unknown',country='JP',region='JP-13',ref='site.test'}={})=>({
  timestampMs:at,sampleInterval:weight,indexes:[id(link)],
  blobs:[id(3),id(alias),country,region,'ios','safari','mobile',ref,'unknown','unknown',bot,'1'],
  doubles:[1,9,302,3],
});

test('per-row weights, Japan midnight boundaries and independent dimensions', async t=>{
  const {db}=fixture(t);
  const samples=[point({weight:2}),point({weight:5,at:start+day-1,alias:4,bot:'likely'}),
    point({link:5,country:'DE',region:'DE-BE',bot:'verified',ref:'unlisted.test'})];
  assert.deepEqual(await replaceAnalyticsDay(db,snapshot(samples)),{applied:true});
  const view=await readAnalytics(db,{...period,hourly:true,dimension:'country'});
  assert.deepEqual(view.daily,[{date:period.from,clicks:8,botClicks:6,sampled:true,status:'complete',uniqueEstimate:null}]);
  assert.equal(view.hourly.length,24);
  assert.equal(view.hourly[0].hour,new Date(start).toISOString());
  assert.equal(view.hourly[0].clicks,3);
  assert.equal(view.hourly[1].clicks,null);
  assert.equal(view.hourly[23].clicks,5);
  assert.deepEqual(view.dimension.values,[{value:'JP',clicks:7},{value:'DE',clicks:1}]);
  const one=await readAnalytics(db,{...period,linkId:id(1),dimension:'publicUrl'});
  assert.equal(one.daily[0].clicks,7);
  assert.deepEqual(one.dimension.values,[{value:id(4),clicks:5},{value:id(2),clicks:2}]);
  const refs=await readAnalytics(db,{...period,dimension:'referrer'});
  assert.deepEqual(refs.dimension.values,[{value:'site.test',clicks:7},{value:'other',clicks:1}]);
});

test('newer replacement removes obsolete rows atomically; stale and retry arrivals cannot double count',async t=>{
  const {db,sql,trace}=fixture(t);
  const old=snapshot([point({weight:5,link:8})]);
  const fresh=snapshot([point({weight:2})],{observedAt:start+day+1});
  await replaceAnalyticsDay(db,old);
  assert.equal((await replaceAnalyticsDay(db,fresh)).applied,true);
  assert.equal((await replaceAnalyticsDay(db,fresh)).applied,false);
  assert.equal((await replaceAnalyticsDay(db,old)).applied,false);
  await db.batch(trace[0]); // same run ID and SQL after its replacement
  assert.equal(sql.prepare('SELECT count(*) AS n FROM analytics_rollup_runs WHERE completed_at IS NULL').get().n,0);
  assert.equal((await replaceAnalyticsDay(db,snapshot([],{coverage:'missing',observedAt:start+day+2}))).applied,false);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM analytics_rollup_runs').get().n,2);
  const view=await readAnalytics(db,{...period,hourly:true,dimension:'publicUrl',linkId:id(8)});
  assert.equal(view.daily[0].clicks,null);
  assert.equal(view.hourly[0].clicks,null);
  assert.deepEqual(view.dimension.values,[]);
  assert.equal((await readAnalytics(db,period)).daily[0].clicks,2);
  await replaceAnalyticsDay(db,snapshot([],{observedAt:start+day+3}));
  for (const table of ['analytics_daily','analytics_hourly','analytics_dimensions']) {
    assert.equal(sql.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
  }
});

test('a late SQL failure rolls back the entire day including checkpoint and quality',async t=>{
  const {db,sql}=fixture(t);
  await replaceAnalyticsDay(db,snapshot([point()],{coverage:'partial'}));
  const query={...period,hourly:true,dimension:'country'};
  const before=await readAnalytics(db,query);
  sql.exec("CREATE TRIGGER abort_tx BEFORE INSERT ON analytics_checkpoints BEGIN SELECT RAISE(ABORT,'private test detail'); END");
  await assert.rejects(replaceAnalyticsDay(db,snapshot([point({weight:10})],{observedAt:start+day+1})),
    {message:'analytics-storage-unavailable'});
  assert.deepEqual(await readAnalytics(db,query),before);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM analytics_rollup_runs').get().n,1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM analytics_checkpoints').get().n,0);
});

test('reported gaps, unobserved days, partial periods and explicit zeros remain distinct',async t=>{
  const {db,sql}=fixture(t);
  const put=(n,coverage,samples)=>replaceAnalyticsDay(db,snapshot(samples,{
    date:date(start+n*day),observedAt:start+(n+1)*day,coverage,
  }));
  await put(3,'complete',[]);
  await put(0,'missing',[]);
  await put(2,'partial',[point({at:start+2*day,weight:4})]);
  await put(4,'partial',[]);
  const query={from:period.from,through:date(start+4*day),hourly:true};
  const view=await readAnalytics(db,query);
  assert.deepEqual(view.daily.map(row=>[row.status,row.clicks,row.sampled]),[
    ['missing',null,null],['unrecorded',null,null],['partial',4,true],['complete',0,false],['partial',null,false],
  ]);
  assert.ok(view.daily.every(row=>row.uniqueEstimate===null));
  assert.equal(view.hourly[49].clicks,null);
  assert.equal(view.hourly[72].clicks,0);
  assert.equal(sql.prepare('SELECT last_completed_at FROM analytics_checkpoints').get().last_completed_at,start+4*day);
  assert.equal((await readAnalytics(db,{...query,linkId:id(99)})).daily[2].clicks,null);
});

test('malformed samples, private data, unsupported schemas and unsafe ranges cause no writes',async t=>{
  const {db,trace}=fixture(t);
  for (const change of [
    {indexes:['https://private.test']},{sampleInterval:0},{sampleInterval:1.5},{sampleInterval:Infinity},
    {sampleInterval:1_000_001},{timestampMs:start-1},{timestampMs:start+day},{doubles:[1,0,410,1]},
    {doubles:[2,0,302,1]},{doubles:[1,0,302,1.5]}, {blobs:[]},
    ...['private','192.0.2.10','JP?secret','Tokyo','Mozilla/private','secret','device/secret',
      'https://private.test/path','private','visitor','private','2'].map((value,index)=>({
      blobs:point().blobs.with(index,value),
    })),
  ]) await assert.rejects(replaceAnalyticsDay(db,snapshot([{...point(),...change}])),{message:'invalid-analytics-snapshot'});
  for(const change of [{date:'2025-02-30'},{coverage:'missing'},{observedAt:start+1},
    {observedAt:Date.now()+day},{samples:Array(10001).fill(point())}]){
    await assert.rejects(replaceAnalyticsDay(db,snapshot([point()],change)),RangeError);
  }
  for(const change of [{through:date(start-day)},{through:date(start+366*day)},{linkId:"' OR 1=1"},
    {dimension:'unknown'},{from:date(start-100*day),hourly:true}]) {
    await assert.rejects(readAnalytics(db,{...period,...change}),RangeError);
  }
  assert.deepEqual(trace,[]);
});

test('10k samples fit a bounded batch; high cardinality is rejected, never silently truncated',async t=>{
  const {db,trace}=fixture(t);
  const samples=Array.from({length:10_000},(_,i)=>point({link:1+i%250}));
  await replaceAnalyticsDay(db,snapshot(samples));
  assert.ok(trace[0].length<50);
  assert.ok(trace[0].every(q=>q.args.every(a=>typeof a!=='string' || a.length<2_000_000)));
  assert.equal((await readAnalytics(db,period)).daily[0].clicks,10_000);
  await assert.rejects(replaceAnalyticsDay(db,snapshot(Array.from({length:1000},(_,link)=>point({link})))),
    {message:'analytics-row-budget'});
  assert.equal(trace.length,2);
});

test('redirect emitter to Analytics D1 round trip never binds raw headers or destinations',async t=>{
  const {recordRedirect}=await import('../../../apps/redirect-worker/dist/analytics.js');
  const {db,trace}=fixture(t);
  const points=[];
  const request=new Request('https://short.test/secret?token=private',{headers:{
    'CF-Connecting-IP':'192.0.2.5','User-Agent':'Firefox/100.0 secret',
    Referer:'https://private.site.test/secret?token=private',
  }});
  recordRedirect(request,{ANALYTICS_ENABLED:'true',ANALYTICS_REFERRER_DOMAINS:'site.test',
    REDIRECT_ANALYTICS:{writeDataPoint(point){points.push(point);}}},id(1),id(3),id(2),7,Date.now());
  assert.equal(points.length,1);
  await replaceAnalyticsDay(db,snapshot([{...points[0],timestampMs:start,sampleInterval:4}]));
  assert.doesNotMatch(JSON.stringify(trace),/private|secret|192\.0\.2\.5|Firefox\/100|short\.test/);
  for (const [dimension,value] of [['referrer','site.test'],['revision','7'],['browser','firefox']]) {
    const view=await readAnalytics(db,{...period,dimension});
    assert.deepEqual(view.dimension.values,[{value,clicks:4}]);
  }
});

test('ordered dimension remainder is explicitly truncated rather than silently disappearing',async t=>{
  const {db}=fixture(t);
  await replaceAnalyticsDay(db,snapshot(Array.from({length:201},(_,n)=>point({alias:n,weight:n+1}))));
  const {dimension}=await readAnalytics(db,{...period,dimension:'publicUrl'});
  assert.equal(dimension.truncated,true);
  assert.equal(dimension.values.length,200);
  assert.deepEqual(dimension.values[0],{value:id(200),clicks:201});
});

test('top links rank weighted daily counts once and stop at fifty with a stable tie break',async t=>{
  const {db}=fixture(t);
  const samples=Array.from({length:51},(_,i)=>point({link:51-i}));
  samples.push(point({link:51,weight:3}));
  await replaceAnalyticsDay(db,snapshot(samples));
  const {dimension}=await readAnalytics(db,{...period,dimension:'link'});
  assert.equal(dimension.truncated,true);
  assert.equal(dimension.values.length,50);
  assert.deepEqual(dimension.values[0],{value:id(51),clicks:4});
  assert.deepEqual(dimension.values[1],{value:id(1),clicks:1});
  assert.deepEqual(dimension.values.at(-1),{value:id(49),clicks:1});
  await assert.rejects(readAnalytics(db,{...period,dimension:'link',linkId:id(1)}),RangeError);
});

test('successful 303 grants aggregate with 302 while preserving distinct public URL attribution',async t=>{
  const {db}=fixture(t);
  const confirmation=point({alias:5});
  confirmation.doubles[2]=303;
  await replaceAnalyticsDay(db,snapshot([point(),confirmation]));
  const report=await readAnalytics(db,{...period,linkId:id(1),dimension:'publicUrl'});
  assert.equal(report.daily[0].clicks,2);
  assert.deepEqual(report.dimension.values,[{value:id(2),clicks:1},{value:id(5),clicks:1}]);
});
