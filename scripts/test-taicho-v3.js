// 実ストレージやネットワークを使わない。新旧の領域・排他・中断を独立に再現。
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../taicho/index.html'),'utf8');
const source=html.split('// TEST:MODEL-BEGIN')[1].split('// TEST:MODEL-END')[0];
const k3='taicho-log-v3',k2='taicho-log-v2',k1='taicho-log-v1',day='2026-12-10';
const time=day+'T01:00:00Z', am={id:day+'-am',date:day,slot:'am',mood:1,energy:0,note:'架空',savedAt:time,updatedAt:time,
  done:['食事','外出','入浴'],meds:[],extra:{test:[1,2]}};
const v2={v:2,meds:[],items:[am],changes:[],fiction:true};
const v1={entries:[{mode:'wake',t:time,mood:0,energy:null,note:'架空',other:1}]};
const json=JSON.stringify,plain=x=>JSON.parse(json(x));
async function open(initial={},flags={}){
  const map=new Map(Object.entries(initial)),els={},writes=[];
  const ctx=vm.createContext({crypto:require('node:crypto').webcrypto,TextEncoder,
    location:{origin:flags.production?'https://sugarsgith.github.io':'http://localhost'},
    document:{querySelector:id=>els[id]??={}},confirm:()=>!flags.cancel,
    navigator:{locks:flags.noLock?undefined:{request:async (key,opt,cb)=>{
      assert.equal(key,k3);flags.beforeLock?.(map);return cb(flags.busy?null:{});
    }}},
    localStorage:{getItem(k){if(flags.readError)throw Error();return map.get(k)??null},
      setItem(k,s){assert.equal(k,k3);if(flags.quota)throw Error();writes.push(k);map.set(k,s);flags.afterWrite?.(map)}}
  });
  vm.runInContext(source,ctx);
  const run=code=>vm.runInContext(code,ctx);
  await run('boot()');
  const migrate=()=>run("(async()=>{const {data,marks}=await mergeLegacy(S,db.old,()=>false,db.device.rows);return persist(data,{merged:true,device:{...db.hashes,rows:marks}})})()");
  return {map,writes,flags,run,migrate,stage:()=>run('db.stage'),state:()=>plain(run('S'))};
}
test('01–02 明示移行のみ、破損と新しい版を自動降格しない',async()=>{
  const a=await open({[k1]:json(v1)});
  assert.equal(a.stage(),'migrate');assert.equal(a.writes.length,0);
  assert.ok(await a.migrate());assert.equal(a.state().items[0].other,1);
  assert.equal(a.map.has(k2),false);assert.equal(a.map.get(k1),json(v1));
  for(const raw of ['{','',json({v:4}),json({...v2,v:3})]){
    for(const key of [k2,k3]){
      const b=await open({[k1]:json(v1),[k2]:json(v2),[key]:raw});
      assert.equal(b.stage(),'blocked');assert.equal(b.run('rawRecovery'),raw);assert.equal(b.writes.length,0);
    }
  }
  assert.equal((await open({}, {noLock:true})).stage(),'blocked');
});
test('03・09 旧データ保持、削除した朝と候補は再取り込みで戻らない',async()=>{
  const a=await open({[k2]:json({...v2,meds:['架空候補']})});
  await a.migrate();const old=a.run('S');
  assert.ok(await a.run("persist({...setDaily(S,'2026-12-10',{bath:true}),items:[],meds:[]})"));
  assert.equal(a.state().daily[day].bath.value,true);
  const after=await a.run('mergeLegacy(S,db.old,()=>true)');
  assert.equal(after.data.items.length+after.data.meds.length,0);
  const merge=a.run('mergeV3');
  for(const [l,r] of [[old,a.run('S')],[a.run('S'),old]])assert.equal(merge(l,r).items.length,0);
  assert.equal(a.state().history.items['#'+am.id].state,'removed');
});
test('04–07 項目単位の合流、消去と再入力、逆順、別時計、同履歴の異値',async()=>{
  const a=await open(),b=await open(),merge=a.run('mergeV3');
  const set=a.run('setDaily'),s=a.run('empty()');
  const p=set(s,day,{breakfast:'skipped',lunch:'eaten',weight10:602});
  const q=b.run('setDaily')(s,day,{dinner:'skipped',outMinutes:0});
  const m=merge(p,q);
  assert.deepEqual(plain(m),plain(merge(q,p)));assert.equal(m.daily[day].outMinutes.value,0);
  const clear=set(m,day,{lunch:null}),again=set(clear,day,{lunch:'skipped'});
  clear.daily[day].meals.lunch.updatedAt='2024-01-01T00:00:00Z';
  for(const z of [merge(clear,p),merge(p,clear),merge(clear,merge(clear,p))]){
    assert.equal(z.daily[day].meals.lunch.state,'clear');assert.equal(z.daily[day].meals.dinner.value,'skipped');
  }
  assert.equal(merge(again,clear).daily[day].meals.lunch.value,'skipped');
  const conflict=b.run('setDaily')(p,day,{lunch:'skipped'});
  assert.throws(()=>merge(clear,conflict,()=>{throw Error('保留')}),/保留/);
  const resolved=merge(clear,conflict,()=>false);
  assert.deepEqual(plain(merge(resolved,conflict)),plain(resolved));
  const fake=plain(p);fake.daily[day].weight10.value++;
  assert.throws(()=>merge(p,fake),/同じ履歴/);
  const equal=b.run('setDaily')(s,day,{weight10:602});
  assert.deepEqual(plain(merge(p,equal)),plain(merge(equal,p)));
});
test('08 候補の同名、順序、削除、過去選択、再追加',async()=>{
  const a=await open(),add=a.run('setCustom'),merge=a.run('mergeV3');
  const s=add(a.run('S'),' 架空<α> ');
  for(const x of ['','   ','その他','架空<α>'])assert.throws(()=>add(s,x));
  const x=add(add(s,'架空β'),'架空<α>',true);
  assert.equal(merge(s,x).customSe[0].state,'removed');
  assert.equal(add(x,'架空<α>').customSe[0].order,1);
});
test('12–13 版、環境、壊れたJSON、未知拡張、重複キー、数値精度',async()=>{
  const a=await open(),b=await open({},{production:true});
  for(const [l,r] of [[a,b],[b,a]]){
    const raw=l.run('JSON.stringify(envelope(S,{example:2}))');
    assert.equal(l.run('decode')(raw).extras.example,2);
    assert.throws(()=>r.run('decode')(raw),/環境/);
    const f=JSON.parse(raw);f.data.environment=r.run('environment');assert.throws(()=>l.run('decode')(json(f)));
  }
  for(const bad of ['{"x":1,"x":2}','{"a":9007199254740993}',json({...v2,daily:{}}),json({...v2,entries:[]}),json({...v2,v:4}),json({...v1,entries:[...v1.entries,...v1.entries]})])
    assert.throws(()=>a.run('decode')(bad));
});
test('14–15 容量・排他・保存直前の変更・読戻し失敗・書込み後の旧側変更',async()=>{
  for(const flags of [{quota:true},{busy:true},{beforeLock:m=>m.set(k2,'changed')},{cancel:true}]){
    const a=await open({[k2]:json(v2)},flags);
    if(!flags.cancel){assert.equal(await a.migrate(),false);assert.equal(a.writes.length,0);assert.equal(a.state().items.length,0)}
    else {const b=await open({},flags);assert.equal(await b.run('persist(S)'),false);assert.equal(b.writes.length,0)}
  }
  for(const mode of ['read','old']){
    const a=await open({[k2]:json(v2)});
    a.flags.afterWrite=m=>{if(mode==='read')a.flags.readError=true;else m.set(k2,json({...v2,items:[]}))};
    assert.equal(await a.migrate(),false);assert.equal(a.stage(),'blocked');assert.equal(a.state().items.length,0);
    assert.equal(await a.migrate(),false);assert.equal(a.writes.length,1);
    const b=await open(Object.fromEntries(a.map));
    assert.equal(b.state().items.length,1);assert.equal(b.stage(),mode==='read'?'ready':'collect');
  }
});
test('16–17 旧側追記・両側編集・旧削除の保留・別領域へ復元',async()=>{
  const a=await open({[k2]:json(v2)});await a.migrate();
  assert.ok(await a.run("persist({...setDaily(S,'2026-12-10',{weight10:600}),items:[{...S.items[0],note:'新版'}]})"));
  const k3raw=a.map.get(k3);
  const newer={...v2,items:[{...am,note:'旧側'}, {...am,id:'m-1',slot:'any'}]};
  const b=await open({[k2]:json(newer),[k3]:k3raw});assert.equal(b.stage(),'collect');
  assert.ok(await b.migrate());assert.equal(b.state().items[0].note,'新版');assert.equal(b.state().items.length,2);
  assert.equal(b.map.get(k2),json(newer));
  const c=await open({[k3]:b.map.get(k3),[k2]:json({...v2,items:[]})});
  assert.ok(await c.migrate());assert.equal(c.state().items.length,2);
  const e=c.run('JSON.stringify(envelope(S,db.extras))'),fresh=await open();
  const restored=fresh.run('decode')(e);
  assert.deepEqual(plain(fresh.run('mergeV3')(fresh.run('S'),restored.data)),c.state());
  assert.equal(fresh.writes.length,0);
});

test('03・16 削除後に旧側だけで編集した行は確認し、同じ旧控えで再提示しない',async()=>{
  const a=await open({[k2]:json(v2)});await a.migrate();
  assert.ok(await a.run('persist({...S,items:[]})'));
  const changed={...v2,items:[{...am,note:'架空の追記'}]};
  let asks=0;
  const keep=()=>{asks++;return false};
  const merge=a.run('mergeLegacy');
  const current=a.run('S');
  const declined=await merge(current,changed,keep);
  assert.equal(asks,1);assert.equal(declined.data.items.length,0);
  await merge(declined.data,changed,keep);assert.equal(asks,1);
  const accepted=await merge(current,changed,()=>true);
  assert.equal(accepted.data.items[0].note,'架空の追記');
  assert.equal((await merge(accepted.data,v2,keep)).data.items[0].note,'架空の追記');
});
test('06–09 入れ子の拡張、同じ時点の並行更新・削除、履歴を含めた再取り込み',async()=>{
  const a=await open({[k2]:json(v2)});await a.migrate();
  const b=await open(Object.fromEntries(a.map));
  const set=a.run('setDaily'),merge=a.run('mergeV3');
  const old=set(a.run('S'),day,{lunch:'eaten'});
  old.daily[day].extra={nested:[5,'架空']};old.daily[day].meals.lunch.future={n:1};
  const newer=set(old,day,{lunch:null});
  const m=merge(old,newer);
  assert.equal(m.daily[day].meals.lunch.future.n,1);
  assert.deepEqual(plain(m.daily[day].extra),{nested:[5,'架空']});
  const clash=plain(newer);clash.daily[day].meals.lunch.future.n=2;
  assert.throws(()=>merge(old,clash),/競合/);
  assert.ok(await a.run('persist({...S,items:[]})'));
  assert.ok(await b.run("persist({...S,items:[{...S.items[0],note:'別の端末'}]})"));
  const l=a.run('S'),r=b.run('S');
  assert.throws(()=>merge(l,r,()=>{throw Error('未確定')}),/未確定/);
  const resolved=merge(l,r,()=>false);
  assert.equal(merge(r,resolved).items.length,0);
  assert.deepEqual(plain(merge(resolved,l)),plain(resolved));
  const kept=merge(l,r,()=>true);
  assert.equal(merge(kept,l).items[0].note,'別の端末');
});
test('14–16 ロック待ち中に別画面で変更、確定直後の中断を強制する',async()=>{
  const a=await open({[k2]:json(v2)});await a.migrate();
  const prior=a.state(),newRaw=a.map.get(k3)+' ';
  a.flags.beforeLock=map=>map.set(k3,newRaw);
  assert.equal(await a.run("persist(setDaily(S,'2026-12-10',{weight10:550}))"),false);
  assert.equal(a.map.get(k3),newRaw);assert.deepEqual(a.state(),prior);
  assert.equal(a.writes.length,1);
  const b=await open(Object.fromEntries(a.map));
  b.flags.afterWrite=map=>map.set(k3,'{broken');
  assert.equal(await b.run('persist({...S,items:[]})'),false);
  assert.equal(b.stage(),'blocked');assert.deepEqual(b.state(),prior);
  assert.equal(b.run('rawRecovery'),'{broken');
});
