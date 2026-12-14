// node --test scripts/test-taicho.js (Node.js 18+). 架空データのみ。ブラウザの保存領域には触れない。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '../taicho/index.html'), 'utf8');
const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m => m[1].includes('function renderSum()'))[1];
const app = new vm.Script(code, {filename:'taicho/index.html'});
const key = 'taicho-log-v2', legacyKey = 'taicho-log-v1';
const date = '2026-06-10', t = date+'T00:00:00.000Z', later = date+'T01:00:00.000Z';
const am = {id:date+'-am',date,slot:'am',savedAt:t,updatedAt:t,mood:1,energy:0,done:['食事'],meds:[],se:['その他'],note:''};
const any = {...am,id:'m-example',slot:'any'};
const change = {id:'c-example',date,med:'架空候補',kind:'開始',memo:''};
const base = {v:2,items:[am],meds:[],changes:[]};
const legacy = {entries:[{mode:'wake',t,mood:0,energy:null,ext:1}],top:2};
const raw = x => typeof x==='string'?x:JSON.stringify(x);

async function open(data,old,options={}){
  const store=new Map(options.seed),els=new Map(),flags={writes:0,...options};
  const mutations=[];
  if(data!==undefined)store.set(key,raw(data));
  if(old!==undefined)store.set(legacyKey,raw(old));
  function el(id){
    if(!els.has(id))els.set(id,{id,value:'',dataset:{},classList:{toggle(){}},addEventListener(){},closest(){return null}});
    return els.get(id);
  }
  for(const m of html.matchAll(/id="([\w-]+)"/g))el(m[1]);
  const ctx=vm.createContext({
    location:{origin:'http://localhost'},crypto:require('node:crypto').webcrypto,TextEncoder,
    confirm:()=>!flags.cancel,prompt:()=>flags.choice||'1',addEventListener(){},
    document:{addEventListener(){},
      querySelector:s=>el(s.slice(1)),
      querySelectorAll:s=>s==='button'?['exp','imp','copyExport','save','del'].map(el):[]
    },
    localStorage:{
      getItem(k){
        if(flags.readError)throw Error('read');
        if(flags.beforeRead)flags.beforeRead(k,store);
        return store.get(k)??null;
      },
      clear(){mutations.push(['clear']);store.clear()},
      removeItem(k){mutations.push(['remove',k]);store.delete(k)},
      setItem(k,v){
        mutations.push(['set',k]);
        if(flags.writeError)throw Error('quota');
        flags.writes++;store.set(k,v);
      }
    },
    navigator:{locks:{request:async (k,o,f)=>f({})},clipboard:{writeText:async text=>{
      if(flags.copyError)throw Error('denied');
      flags.copied=text;
    }}}
  });
  app.runInContext(ctx);
  const run=s=>vm.runInContext(s,ctx);
  const click=(id,dataset={})=>el(id).onclick({target:{closest:()=>({dataset})}});
  const edit=(slot='am')=>run("sel='"+date+"';mode='"+slot+"';loadForm()");
  async function importText(obj){
    el('io').value=raw(obj);el('io').oninput();await click('imp');
    return el('iomsg').textContent;
  }
  await run('ready');
  const k3='taicho-log-v3',state=()=>JSON.parse(run('JSON.stringify(S)'));
  if(run('db.stage')==='migrate'&&!options.pending){
    const failure=flags.writeError;flags.writeError=false;
    await click('reviewOld');flags.writeError=failure;
    assert.equal(run('db.stage'),'ready');flags.writes=0;
  }
  return {el,run,edit,click,importText,flags,store,mutations,ctx,k3,initial:state(),read:()=>JSON.parse(store.get(k3)).backup.data,state};
}

test('破損・未対応版では v1 に戻らず、原文を救出し再コピーできる',async()=>{
  for(const original of ['{broken\r\n', '', raw({...base,v:3,entries:[]})]){
    const a=await open(original,legacy,{copyError:true});
    assert.ok(a.run('loadBlocked')&&a.el('imp').disabled);
    assert.equal(await a.run('persist(S)'),false);
    await a.importText(base);assert.equal(a.flags.writes,0);
    await a.click('exp');
    assert.equal(a.el('io').value,original);
    assert.match(a.el('iomsg').textContent,/手動/);
    a.flags.copyError=false;
    await a.click('copyExport');
    assert.equal(a.flags.copied,original);
    assert.equal(a.flags.writes,0);
  }
  const a=await open(base,undefined,{readError:true});
  await a.click('exp');
  assert.match(a.el('iomsg').textContent,/読み出せません/);
  assert.equal(a.flags.copied,undefined);
});

test('通常書き出し、専用コピー、貼り付け時の古いコピー無効化',async()=>{
  const a=await open(base);
  await a.click('exp');
  assert.deepEqual(JSON.parse(a.flags.copied).data,a.initial);
  a.flags.copied=null;
  await a.click('copyExport');
  assert.equal(a.flags.copied,a.el('io').value);
  a.el('io').value='別の入力';a.el('io').oninput();
  assert.ok(a.el('copyExport').disabled);
});

test('v1 移行は保存成功後に確定、失敗時には元の文字列が残る',async()=>{
  const a=await open(undefined,legacy);
  assert.equal(a.read().items[0].ext,1);
  assert.equal(a.read().top,2);
  assert.equal(a.store.get(legacyKey),raw(legacy));
  assert.match(await a.importText(legacy),/追加0件、更新0件/);
  for(const old of [legacy,{entries:[{...legacy.entries[0],t:123}]},{bad:1}]){
    const b=await open(undefined,old,{pending:true,writeError:old===legacy});
    if(old===legacy)await b.click('reviewOld');
    assert.ok(b.run('loadBlocked')||b.run('db.stage')==='migrate');
    assert.equal(b.state().items.length,0);
    assert.equal(b.store.has(key),false);
    await b.click('exp');
    assert.equal(b.flags.copied,raw(old));
  }
  let reads=0;
  const c=await open(undefined,legacy,{pending:true,beforeRead(k,m){if(k===key&&++reads===2)m.set(key,raw(base))}});
  await c.click('reviewOld');assert.equal(c.flags.writes,0);
  assert.equal(c.store.get(key),raw(base));
  assert.ok(c.run('loadBlocked'));
});

test('別画面の更新・削除・将来版・読み出し失敗を上書きせず入力を保持',async()=>{
  for(const next of [raw({...base,extra:2}),raw({...base,v:3}),'broken',null,undefined]){
    const a=await open(base);const prev=a.store.get(a.k3);a.edit();a.el('note').value='編集中';
    if(next===undefined)a.flags.readError=true;
    else if(next===null)a.store.delete(a.k3);
    else a.store.set(a.k3,next);
    await a.click('save');
    assert.ok(a.run('loadBlocked'));
    assert.match(a.el('storageMsg').textContent,/再読み込み/);
    assert.equal(a.el('note').value,'編集中');
    assert.deepEqual(a.state(),a.initial);
    assert.equal(a.flags.writes,0);
    await a.click('exp');
    assert.equal(a.flags.copied,next??prev);
  }
  const a=await open();a.store.set(key,raw(base));
  assert.match(await a.importText(base),/再読み込み/);
  assert.equal(a.flags.writes,0);
});

test('保存失敗後の編集、随時追加の再試行、候補・変更履歴・削除・取り込み',async()=>{
  const initial={...base,items:[am,any],meds:['架空候補'],changes:[change]};
  const a=await open(initial,undefined,{writeError:true});a.edit();
  a.el('note').value='未保存';await a.click('save');
  assert.equal(a.el('note').value,'未保存');
  await a.click('del');await a.click('hist',{id:any.id});
  a.el('newmed').value='架空候補2';await a.click('addmed');
  assert.equal(a.el('newmed').value,'架空候補2');
  await a.click('meds',{x:'架空候補'});
  a.el('cmed').value='架空候補';a.el('ckind').value='開始';a.el('cmemo').value='入力';
  await a.click('cadd');await a.click('clist',{id:change.id});
  assert.equal(a.el('cmemo').value,'入力');
  a.el('cmed').value=a.el('cmemo').value=a.el('newmed').value='';
  const incoming={...base,items:[{...am,updatedAt:later,note:'別端末'}]};
  assert.match(await a.importText(incoming),/保存できません/);
  assert.equal(a.el('io').value,raw(incoming));
  assert.deepEqual(a.state(),a.initial);assert.deepEqual(a.read(),a.initial);
  a.edit('any');a.run('mood=0');a.el('note').value='追加';await a.click('save');
  assert.deepEqual(a.state(),a.initial);
  assert.equal(a.el('note').value,'追加');
  a.flags.writeError=false;await a.click('save');
  assert.equal(a.read().items.length,3);
  assert.equal(a.read().items.filter(x=>x.note==='追加').length,1);
  await a.click('hist',{id:any.id});await a.click('clist',{id:change.id});await a.click('meds',{x:'架空候補'});
  assert.deepEqual(a.read().changes,[]);assert.deepEqual(a.read().meds,[]);
  assert.equal(a.read().items.length,2);
  a.edit();await a.click('del');assert.equal(a.read().items.length,1);
});

test('時点別保存条件、候補 next の不正、睡眠計算、空欄と 0 分、未知フィールド',async()=>{
  const a=await open({...base,top:{n:1},items:[{...am,x:1,sleepBed:'23:00',sleepWake:'07:00',sleep:7.5,sleepAwakeMinutes:30}]});
  a.edit();a.run('mood=null;energy=null');await a.click('save');
  assert.equal(a.flags.writes,0);
  a.run('mood=8');await a.click('save');assert.equal(a.flags.writes,0);
  a.edit();a.el('awake').value='481';await a.click('save');assert.equal(a.flags.writes,0);
  a.el('awake').value='';await a.click('save');
  const item=a.read().items[0];
  assert.equal(item.sleep,8);assert.ok(!('sleepAwakeMinutes' in item));
  assert.equal(item.x,1);assert.equal(a.read().top.n,1);
  a.el('awake').value='0';await a.click('save');assert.equal(a.read().items[0].sleepAwakeMinutes,0);
  a.el('awake').value='30';await a.click('save');assert.equal(a.read().items[0].sleep,7.5);
  assert.equal(a.run("sleepMinutes('07:00','07:00')"),1440);
});

test('取り込みを繰り返しても重複せず、日時の実順、未知項目、明示クリアを維持',async()=>{
  const a=await open({...base,local:1,items:[{...am,left:1,sleepBed:'23:00',sleepWake:'07:00',sleep:7.5,sleepAwakeMinutes:30},any]});
  const incoming={...base,other:2,items:[{...am,right:2,updatedAt:later,sleep:8},{...any,note:'変更',updatedAt:later}],changes:[change]};
  assert.match(await a.importText(incoming),/追加1件、更新1件/);
  const first=a.read();
  assert.equal(first.items[1].note,'');assert.equal(first.items[0].left,1);assert.equal(first.items[0].right,2);
  assert.equal(first.other,2);assert.equal(first.local,1);
  assert.ok(!('sleepAwakeMinutes' in first.items[0]));
  assert.match(await a.importText(incoming),/追加0件、更新0件/);
  assert.deepEqual(a.read(),first);
  await a.importText({...base,items:[{...am,updatedAt:date+'T08:00:00+09:00'}]});
  assert.deepEqual(a.read().items,first.items);
  const afterOld=a.read();
  assert.match(await a.importText({...base,local:3}),/競合/);
  assert.match(await a.importText({...base,v:3,entries:[]}),/取り込めません/);
  assert.deepEqual(a.read(),afterOld);
});

test('全期間で中心・マーカー・日付が一致し、欠測セルと最終端数週を保持',async()=>{
  const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<.01,actual+' != '+expected);
  for(const period of [7,14,30,90,180,365]){
    const a=await open(base);
    const span=period>=180?7:1,n=Math.ceil(period/span);
    const d=a.run('ad(today,1-'+period+')'),end=a.run('today');
    const row=(day,mood,sleep)=>({...am,date:day,id:day+'-am',meds:['架空候補'],mood,sleep});
    const incoming={...base,items:[row(d,-1,6),row(end,3,8)],changes:[{...change,date:end}]};
    const b=await open(incoming);
    await b.importText(incoming);await b.importText(incoming);
    b.run('per='+period+';renderSum()');
    const get=id=>b.el(id).innerHTML;
    assert.match(get('s1'),/平均 <b>\+1<\/b>/);
    assert.match(get('s2'),/平均 <b>7\.0時間<\/b>/);
    assert.match(get('s5'),/食事　2日／記録2日/);
    const first=24+148/n,last=320-148/n;
    const points=[...get('s1').matchAll(/<circle cx="([\d.]+)"/g)];
    assert.equal(points.length,4);near(+points[0][1],first);near(+points[1][1],last);
    assert.match(get('s1'),/<path d="M[^"]+M/);
    const labels=s=>[...s.matchAll(/<text x="([\d.]+)" [^>]*text-anchor="middle"[^>]*><title>([^<]+)<\/title>([^<]+)/g)];
    const ticks=labels(get('s2'));
    assert.equal(ticks.length,7);
    near(+ticks[0][1],first);near(+ticks.at(-1)[1],last);
    const starts=b.run('ad(today,-'+((period-1)%span)+')');
    assert.equal(ticks.at(-1)[3],starts.slice(5).replace('-','/'));
    if(span===7)assert.ok(get('s2').includes('（'+((period-1)%span+1)+'日間）'));
    for(const id of ['s1','s2','s4','s5','s6']){
      const svg=get(id).split('</svg>')[0];
      assert.doesNotMatch(svg,/NaN|Infinity/);
      assert.deepEqual(labels(svg).map(m=>m.slice(1)),ticks.map(m=>m.slice(1)));
      const markers=[...svg.matchAll(/<line x1="([\d.]+)" x2="[\d.]+" [^>]*stroke-dasharray="2 3"/g)];
      assert.ok(markers.length);
      markers.forEach(m=>near(+m[1],last));
      if(id==='s1')continue;
      const bars=[...svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)];
      assert.ok(bars.length>=2);
      for(const [,x,width] of bars){
        assert.ok(+x>=24 && +x + +width<=320);
        near(+x+width/2,+x<170?first:last);
      }
    }
  }
});

test('表示設定は成功後だけ切替。別画面での変更も保護する',async()=>{
  const a=await open(base,undefined,{writeError:true});
  await a.click('ov',{o:'mix'});assert.equal(a.run('ov'),'sep');
  a.flags.writeError=false;await a.click('ov',{o:'mix'});assert.equal(a.run('ov'),'mix');
  a.store.set('taicho-ov','sep');await a.click('ov',{o:'mix'});
  assert.equal(a.store.get('taicho-ov'),'sep');
  assert.match(a.el('ovmsg').textContent,/再読み込み/);
});

test('未知項目のオブジェクトは入れ子や配列内でもキー順を無視する',async()=>{
  const extra={a:1,b:[null,{left:false,right:'例'}]};
  const reordered={b:[null,{right:'例',left:false}],a:1};
  const a=await open({...base,ext:extra,items:[{...am,ext:extra}],changes:[{...change,ext:extra}]});
  const incoming={...base,ext:reordered,items:[{...am,ext:reordered,note:'更新',updatedAt:later}],
    changes:[{...change,ext:reordered}]};
  assert.match(await a.importText(incoming),/追加0件、更新1件/);
  assert.equal(a.read().items[0].note,'更新');
  assert.deepEqual(a.read().items[0].ext,extra);
  assert.deepEqual(a.read().changes[0].ext,extra);
  assert.deepEqual(a.read().ext,extra);
  assert.match(await a.importText(incoming),/追加0件、更新0件/);
});

test('配列の順序・長さ、型、値、キーの競合では先行する追加も含めて取り込みを中止する',async()=>{
  const initial={...base,items:[{...am,ext:{list:[1,2],flag:false}}]};
  const a=await open(initial);
  for(const ext of [{list:[2,1],flag:false},{list:[1],flag:false},{list:[1,'2'],flag:false},
    {list:[1,2],flag:true},{list:[1,2],other:false},{list:[1,2]},{list:{0:1,1:2},flag:false},null]){
    const incoming={...base,meds:['架空候補'],changes:[change],items:[any,{...am,ext,updatedAt:later}]};
    assert.match(await a.importText(incoming),/競合/);
    assert.equal(a.flags.writes,0);
    assert.equal(a.store.get(key),raw(initial));
    assert.deepEqual(a.state(),a.initial);
    assert.equal(a.el('io').value,raw(incoming));
  }
});

test('取得例外では最後に確認した原文の有無を区別し、未取得の変更後データを案内しない',async()=>{
  const a=await open(base);
  a.edit();a.el('note').value='編集中';
  a.store.set(key,raw({...base,extra:1}));a.flags.readError=true;
  await a.click('save');
  assert.match(a.el('storageMsg').textContent,/最後に確認した/);
  assert.doesNotMatch(a.el('storageMsg').textContent,/変更後/);
  assert.equal(a.el('note').value,'編集中');
  assert.equal(a.flags.writes,0);
  await a.click('exp');
  assert.equal(a.flags.copied,a.store.get(a.k3));
  const empty=await open();
  empty.flags.readError=true;await empty.importText(base);
  for(const b of [empty,await open(base,undefined,{readError:true})]){
    assert.ok(b.run('loadBlocked'));
    assert.match(b.el('storageMsg').textContent,/書き出せません/);
    assert.doesNotMatch(b.el('storageMsg').textContent,/救出できます|変更後|最後に確認した/);
    await b.click('exp');
    assert.equal(b.flags.copied,undefined);
    assert.equal(b.flags.writes,0);
  }
});

test('10–11 体重7暦日・欠測・修正・クリア・入力境界、外出の整数',async()=>{
  const a=await open();
  const input=a.run('parseInput'),week=a.run('weekWeight');
  for(const x of ['0','-1','1.11','Infinity','NaN','1e3'])assert.throws(()=>input('weight10',x));
  for(const x of ['1441','-1','1.1','Infinity','NaN','1e3'])assert.throws(()=>input('outMinutes',x));
  for(const x of ['0','1440'])assert.equal(input('outMinutes',x),Number(x));
  assert.equal(input('weight10','0.1'),1);assert.equal(input('weight10',''),null);assert.equal(input('outMinutes',''),null);
  const at=(d,v)=>a.run("S=setDaily(S,'2026-12-"+d+"',{weight10:"+v+"})");
  at('03',590);at('04',600);at('10',620);
  for(const [d,v,mean,count] of [['10',620,61,2],['10',610,60.5,2],['10',null,60,1],['17',null,null,0]]){
    at('10',v);
    assert.deepEqual({...week('2026-12-'+d)},{mean,count});
  }
});
test('04–05 旧doneが数量を補完しない。部分入力と確定0回を区別',async()=>{
  const a=await open({...base,items:[{...am,done:['入浴','外出','食事']}]});
  const status=()=>a.run("dayStatus('"+date+"')");
  const food=()=>a.run('mealStatus')(status().food);
  const patch=p=>a.run("S=setDaily(S,'"+date+"',"+JSON.stringify(p)+")");
  patch({weight10:600});assert.equal(status().legacyFood,true);assert.equal(status().out,null);
  assert.deepEqual([...status().hits],[true,true,true]);
  patch({breakfast:'skipped',bath:null,outMinutes:0});assert.match(food(),/1\/3/);
  assert.equal(status().legacyFood,false);assert.equal(status().out,0);
  assert.deepEqual([...status().hits],[false,false,false]);
  patch({lunch:'skipped',dinner:'skipped'});assert.equal(food(),'食事 0回');
  patch({lunch:null});assert.match(food(),/2\/3/);
  assert.deepEqual(a.state().items,a.initial.items);
});

test('17 K3だけが消えたときは旧版を自動移行せずv3控えを先に確認できる',async()=>{
  const a=await open(base);a.edit();await a.click('del');await a.click('exp');
  const b=await open(base,undefined,{pending:true});
  assert.equal(b.run('db.stage'),'migrate');assert.equal(b.flags.writes,0);
  assert.match(await b.importText(a.flags.copied),/取り込みました/);
  assert.equal(b.run('db.stage'),'collect');assert.equal(b.state().items.length,0);
  await b.click('reviewOld');assert.equal(b.run('db.stage'),'ready');
  assert.equal(b.state().items.length,0);assert.equal(b.store.get(key),raw(base));
});

// 旧画面の原文は整形せず、アプリと同じ模擬領域で独立した救出ページから照合する。
const recovery=fs.readFileSync(path.join(__dirname,'../taicho/recovery.html'),'utf8').split('<script>')[1].split('</script>')[0];
const duplicateV1=JSON.stringify({entries:[legacy.entries[0],{...legacy.entries[0],t:later,note:'架空の同日朝'}]},null,2)+'\r\n';
const legacyCases=[['破損','{broken\r\n'],['同日朝の重複',duplicateV1]];
async function rescue(a,version,original){
  const controls={};let copied;
  const el=id=>controls[id]??={};
  vm.runInNewContext(recovery,{location:a.ctx.location,document:{getElementById:el},localStorage:a.ctx.localStorage,
    navigator:{clipboard:{writeText:async text=>{copied=text}}}});
  el('key').value=String(version);el('read').onclick();await el('copy').onclick();
  assert.equal(copied,original);
}
const reboot=seed=>open(undefined,undefined,{seed,pending:true});
const untouched=(a,seed)=>{
  assert.deepEqual([...a.store],seed);assert.deepEqual(a.mutations,[]);assert.equal(a.flags.writes,0);
};
for(const [label,original] of legacyCases){
  test('restoreFirst → 再起動 → 旧側確認 → K3保存と再起動（K2併存・K1 '+label+'）',async()=>{
    const source=await open(base);await source.click('exp');
    const seed=[[legacyKey,original],[key,raw(base)],['taicho-ov','mix']];
    const a=await reboot(seed);
    assert.equal(a.run('db.stage'),'migrate');untouched(a,seed);
    assert.match(await a.importText(source.flags.copied),/取り込みました/);
    assert.equal(a.run('db.stage'),'collect');
    assert.deepEqual(a.mutations,[['set',a.k3]]);
    const saved=[...a.store],b=await reboot(saved);
    assert.equal(b.run('db.stage'),'collect',b.el('storageMsg').textContent);
    assert.equal(b.run('loadBlocked'),false);assert.deepEqual(b.state(),source.state());
    await rescue(b,1,original);untouched(b,saved);
    await b.click('reviewOld');
    assert.equal(b.run('db.stage'),'ready');
    b.edit();b.el('note').value='架空のv3更新';await b.click('save');
    assert.deepEqual(b.mutations,[['set',a.k3],['set',a.k3]]);
    for(const [k,v] of seed)assert.equal(b.store.get(k),v);
    const c=await reboot([...b.store]);assert.equal(c.run('db.stage'),'ready');
    assert.equal(c.state().items[0].note,'架空のv3更新');
    untouched(c,[...b.store]);
    // 読めないK1に変わったら、変更前の照合値を更新せず停止・救出。K3も無変更。
    const changed=original+' ';
    c.store.set(legacyKey,changed);const altered=[...c.store];
    c.run('recheck()');assert.equal(c.run('loadBlocked'),true);untouched(c,altered);
    const bad=await reboot(altered);assert.equal(bad.run('loadBlocked'),true);
    assert.match(bad.el('storageMsg').textContent,/旧v1.*変更.*救出/);
    await rescue(bad,1,changed);await rescue(bad,3,b.store.get(a.k3));untouched(bad,altered);
    const repaired=new Map(altered);
    repaired.set(legacyKey,raw({entries:[{...legacy.entries[0],mode:'any'}]}));
    const d=await reboot([...repaired]);assert.equal(d.run('db.stage'),'collect');
    assert.equal(d.state().items.length,1);untouched(d,[...repaired]);
    await d.click('reviewOld');assert.equal(d.state().items.length,2);
    assert.equal(d.store.get(legacyKey),repaired.get(legacyKey));assert.equal(d.store.get(key),raw(base));
    const broken=new Map(saved);broken.set(a.k3,'{bad-v3');
    const stopped=await reboot([...broken]);assert.equal(stopped.run('loadBlocked'),true);
    await stopped.click('exp');assert.equal(stopped.flags.copied,'{bad-v3');untouched(stopped,[...broken]);
  });
}
for(const withV2 of [false,true]){
  test('K3なし・同日朝の重複v1を無変更で救出 '+(withV2?'正常K2を優先し確認待ち':'K1単体で停止'),async()=>{
    const seed=[[legacyKey,duplicateV1],['taicho-ov','mix'],['fiction-marker','unchanged']];
    if(withV2)seed.push([key,raw(base)]);
    const a=await reboot(seed);
    assert.equal(a.run('db.stage'),withV2?'migrate':'blocked');
    assert.equal(a.run('loadBlocked'),!withV2);
    assert.equal(await a.run('persist(S)'),false);
    await a.click('exp');assert.equal(a.flags.copied,withV2?raw(base):duplicateV1);
    await rescue(a,1,duplicateV1);
    if(withV2)await rescue(a,2,raw(base));
    assert.equal(a.store.has(a.k3),false);untouched(a,seed);
  });
}

test('restoreFirstでK1単体の移行元まで確認済みにしない。復元直前に変わった旧原文も上書きしない',async()=>{
  const src=await open(base);await src.click('exp');
  const a=await reboot([[legacyKey,raw(legacy)]]);
  await a.importText(src.flags.copied);
  const b=await reboot([...a.store]);
  assert.equal(b.run('db.stage'),'collect');untouched(b,[...a.store]);
  const c=await reboot([[key,raw(base)],[legacyKey,duplicateV1]]);
  c.store.set(legacyKey,'{changed');
  const altered=[...c.store];
  await c.importText(src.flags.copied);
  assert.equal(c.run('loadBlocked'),true);untouched(c,altered);
});
test('restoreFirst後のK2追記は未変更の重複K1を参照せず、本人確認まで回収しない',async()=>{
  const src=await open(base);await src.click('exp');
  const a=await reboot([[key,raw(base)],[legacyKey,duplicateV1]]);
  await a.importText(src.flags.copied);
  const changed=raw({...base,items:[am,any]});
  a.store.set(key,changed);
  const seed=[...a.store],b=await reboot(seed);
  assert.equal(b.run('db.stage'),'collect');assert.equal(b.state().items.length,1);
  untouched(b,seed);
  await b.click('reviewOld');
  assert.equal(b.state().items.length,2);assert.deepEqual(b.mutations,[['set',b.k3]]);
  assert.equal(b.store.get(key),changed);assert.equal(b.store.get(legacyKey),duplicateV1);
});
