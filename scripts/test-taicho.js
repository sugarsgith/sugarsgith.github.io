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

function open(data,old,options={}){
  const store=new Map(),els=new Map(),flags={writes:0,...options};
  if(data!==undefined)store.set(key,raw(data));
  if(old!==undefined)store.set(legacyKey,raw(old));
  function el(id){
    if(!els.has(id))els.set(id,{id,value:'',dataset:{},classList:{toggle(){}}});
    return els.get(id);
  }
  for(const m of html.matchAll(/id="([\w-]+)"/g))el(m[1]);
  const ctx=vm.createContext({
    document:{
      querySelector:s=>el(s.slice(1)),
      querySelectorAll:s=>s==='button'?['exp','imp','copyExport','save','del'].map(el):[]
    },
    localStorage:{
      getItem(k){
        if(flags.readError)throw Error('read');
        if(flags.beforeRead)flags.beforeRead(k,store);
        return store.get(k)??null;
      },
      setItem(k,v){
        if(flags.writeError)throw Error('quota');
        flags.writes++;store.set(k,v);
      }
    },
    navigator:{clipboard:{writeText:async text=>{
      if(flags.copyError)throw Error('denied');
      flags.copied=text;
    }}}
  });
  app.runInContext(ctx);
  const run=s=>vm.runInContext(s,ctx);
  const click=(id,dataset={})=>el(id).onclick({target:{closest:()=>({dataset})}});
  const edit=(slot='am')=>run("sel='"+date+"';mode='"+slot+"';loadForm()");
  function importText(obj){
    el('io').value=raw(obj);el('io').oninput();click('imp');
    return el('iomsg').textContent;
  }
  return {el,run,edit,click,importText,flags,store,read:()=>JSON.parse(store.get(key)),state:()=>JSON.parse(run('JSON.stringify(S)'))};
}

test('破損・未対応版では v1 に戻らず、原文を救出し再コピーできる',async()=>{
  for(const original of ['{broken\r\n', '', raw({...base,v:3,entries:[]})]){
    const a=open(original,legacy,{copyError:true});
    assert.ok(a.run('loadBlocked')&&a.el('imp').disabled);
    assert.equal(a.run('persist(S)'),false);
    assert.throws(()=>a.run('merge(S)'));
    await a.click('exp');
    assert.equal(a.el('io').value,original);
    assert.match(a.el('iomsg').textContent,/手動/);
    a.flags.copyError=false;
    await a.click('copyExport');
    assert.equal(a.flags.copied,original);
    assert.equal(a.flags.writes,0);
  }
  const a=open(base,undefined,{readError:true});
  await a.click('exp');
  assert.match(a.el('iomsg').textContent,/読み出せません/);
  assert.equal(a.flags.copied,undefined);
});

test('通常書き出し、専用コピー、貼り付け時の古いコピー無効化',async()=>{
  const a=open(base);
  await a.click('exp');
  assert.deepEqual(JSON.parse(a.flags.copied),base);
  a.flags.copied=null;
  await a.click('copyExport');
  assert.equal(a.flags.copied,a.el('io').value);
  a.el('io').value='別の入力';a.el('io').oninput();
  assert.ok(a.el('copyExport').disabled);
});

test('v1 移行は保存成功後に確定、失敗時には元の文字列が残る',async()=>{
  const a=open(undefined,legacy);
  assert.equal(a.read().items[0].ext,1);
  assert.equal(a.read().top,2);
  assert.equal(a.store.get(legacyKey),raw(legacy));
  assert.match(a.importText(legacy),/追加0件、更新0件/);
  for(const old of [legacy,{entries:[{...legacy.entries[0],t:123}]},{bad:1}]){
    const b=open(undefined,old,{writeError:old===legacy});
    assert.ok(b.run('loadBlocked'));
    assert.equal(b.state().items.length,0);
    assert.equal(b.store.has(key),false);
    await b.click('exp');
    assert.equal(b.flags.copied,raw(old));
  }
  let reads=0;
  const c=open(undefined,legacy,{beforeRead(k,m){if(k===key&&++reads===2)m.set(key,raw(base))}});
  assert.equal(c.flags.writes,0);
  assert.deepEqual(c.read(),base);
  assert.ok(c.run('loadBlocked'));
});

test('別画面の更新・削除・将来版・読み出し失敗を上書きせず入力を保持',async()=>{
  for(const next of [raw({...base,extra:2}),raw({...base,v:3}),'broken',null,undefined]){
    const a=open(base);a.edit();a.el('note').value='編集中';
    if(next===undefined)a.flags.readError=true;
    else if(next===null)a.store.delete(key);
    else a.store.set(key,next);
    a.click('save');
    assert.ok(a.run('loadBlocked'));
    assert.match(a.el('storageMsg').textContent,/再読み込み/);
    assert.equal(a.el('note').value,'編集中');
    assert.deepEqual(a.state(),base);
    assert.equal(a.flags.writes,0);
    await a.click('exp');
    assert.equal(a.flags.copied,next??raw(base));
  }
  const a=open();a.store.set(key,raw(base));
  assert.match(a.importText(base),/再読み込み/);
  assert.equal(a.flags.writes,0);
});

test('保存失敗後の編集、随時追加の再試行、候補・変更履歴・削除・取り込み',()=>{
  const initial={...base,items:[am,any],meds:['架空候補'],changes:[change]};
  const a=open(initial,undefined,{writeError:true});a.edit();
  a.el('note').value='未保存';a.click('save');
  assert.equal(a.el('note').value,'未保存');
  a.click('del');a.click('hist',{id:any.id});
  a.el('newmed').value='架空候補2';a.click('addmed');
  assert.equal(a.el('newmed').value,'架空候補2');
  a.click('meds',{x:'架空候補'});
  a.el('cmed').value='架空候補';a.el('ckind').value='開始';a.el('cmemo').value='入力';
  a.click('cadd');a.click('clist',{id:change.id});
  assert.equal(a.el('cmemo').value,'入力');
  const incoming={...base,items:[{...am,updatedAt:later,note:'別端末'}]};
  assert.match(a.importText(incoming),/保存できません/);
  assert.equal(a.el('io').value,raw(incoming));
  assert.deepEqual(a.state(),initial);assert.deepEqual(a.read(),initial);
  a.edit('any');a.run('mood=0');a.el('note').value='追加';a.click('save');
  assert.deepEqual(a.state(),initial);
  assert.equal(a.el('note').value,'追加');
  a.flags.writeError=false;a.click('save');
  assert.equal(a.read().items.length,3);
  assert.equal(a.read().items.filter(x=>x.note==='追加').length,1);
  a.click('hist',{id:any.id});a.click('clist',{id:change.id});a.click('meds',{x:'架空候補'});
  assert.deepEqual(a.read().changes,[]);assert.deepEqual(a.read().meds,[]);
  assert.equal(a.read().items.length,2);
  a.edit();a.click('del');assert.equal(a.read().items.length,1);
});

test('時点別保存条件、候補 next の不正、睡眠計算、空欄と 0 分、未知フィールド',()=>{
  const a=open({...base,top:{n:1},items:[{...am,x:1,sleepBed:'23:00',sleepWake:'07:00',sleep:7.5,sleepAwakeMinutes:30}]});
  a.edit();a.run('mood=null;energy=null');a.click('save');
  assert.equal(a.flags.writes,0);
  a.run('mood=8');a.click('save');assert.equal(a.flags.writes,0);
  a.edit();a.el('awake').value='481';a.click('save');assert.equal(a.flags.writes,0);
  a.el('awake').value='';a.click('save');
  const item=a.read().items[0];
  assert.equal(item.sleep,8);assert.ok(!('sleepAwakeMinutes' in item));
  assert.equal(item.x,1);assert.equal(a.read().top.n,1);
  a.el('awake').value='0';a.click('save');assert.equal(a.read().items[0].sleepAwakeMinutes,0);
  a.el('awake').value='30';a.click('save');assert.equal(a.read().items[0].sleep,7.5);
  assert.equal(a.run("sleepMinutes('07:00','07:00')"),1440);
});

test('取り込みを繰り返しても重複せず、日時の実順、未知項目、明示クリアを維持',()=>{
  const a=open({...base,local:1,items:[{...am,left:1,sleepBed:'23:00',sleepWake:'07:00',sleep:7.5,sleepAwakeMinutes:30},any]});
  const incoming={...base,other:2,items:[{...am,right:2,updatedAt:later,sleep:8},{...any,note:'変更',updatedAt:later}],changes:[change]};
  assert.match(a.importText(incoming),/追加1件、更新1件/);
  const first=a.read();
  assert.equal(first.items[1].note,'');assert.equal(first.items[0].left,1);assert.equal(first.items[0].right,2);
  assert.equal(first.other,2);assert.equal(first.local,1);
  assert.ok(!('sleepAwakeMinutes' in first.items[0]));
  assert.match(a.importText(incoming),/追加0件、更新0件/);
  assert.deepEqual(a.read(),first);
  a.importText({...base,items:[{...am,updatedAt:date+'T08:00:00+09:00'}]});
  assert.deepEqual(a.read(),first);
  assert.match(a.importText({...base,local:3}),/競合/);
  assert.match(a.importText({...base,v:3,entries:[]}),/取り込めません/);
  assert.deepEqual(a.read(),first);
});

test('全期間で中心・マーカー・日付が一致し、欠測セルと最終端数週を保持',()=>{
  const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<.01,actual+' != '+expected);
  for(const period of [7,14,30,90,180,365]){
    const a=open(base);
    const span=period>=180?7:1,n=Math.ceil(period/span);
    const d=a.run('ad(today,1-'+period+')'),end=a.run('today');
    const row=(day,mood,sleep)=>({...am,date:day,id:day+'-am',meds:['架空候補'],mood,sleep});
    const incoming={...base,items:[row(d,-1,6),row(end,3,8)],changes:[{...change,date:end}]};
    const b=open(incoming);
    b.importText(incoming);b.importText(incoming);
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

test('表示設定は成功後だけ切替。別画面での変更も保護する',()=>{
  const a=open(base,undefined,{writeError:true});
  a.click('ov',{o:'mix'});assert.equal(a.run('ov'),'sep');
  a.flags.writeError=false;a.click('ov',{o:'mix'});assert.equal(a.run('ov'),'mix');
  a.store.set('taicho-ov','sep');a.click('ov',{o:'mix'});
  assert.equal(a.store.get('taicho-ov'),'sep');
  assert.match(a.el('ovmsg').textContent,/再読み込み/);
});

test('未知項目のオブジェクトは入れ子や配列内でもキー順を無視する',()=>{
  const extra={a:1,b:[null,{left:false,right:'例'}]};
  const reordered={b:[null,{right:'例',left:false}],a:1};
  const a=open({...base,ext:extra,items:[{...am,ext:extra}],changes:[{...change,ext:extra}]});
  const incoming={...base,ext:reordered,items:[{...am,ext:reordered,note:'更新',updatedAt:later}],
    changes:[{...change,ext:reordered}]};
  assert.match(a.importText(incoming),/追加0件、更新1件/);
  assert.equal(a.read().items[0].note,'更新');
  assert.deepEqual(a.read().items[0].ext,extra);
  assert.deepEqual(a.read().changes[0].ext,extra);
  assert.deepEqual(a.read().ext,extra);
  assert.match(a.importText(incoming),/追加0件、更新0件/);
});

test('配列の順序・長さ、型、値、キーの競合では先行する追加も含めて取り込みを中止する',()=>{
  const initial={...base,items:[{...am,ext:{list:[1,2],flag:false}}]};
  const a=open(initial);
  for(const ext of [{list:[2,1],flag:false},{list:[1],flag:false},{list:[1,'2'],flag:false},
    {list:[1,2],flag:true},{list:[1,2],other:false},{list:[1,2]},{list:{0:1,1:2},flag:false},null]){
    const incoming={...base,meds:['架空候補'],changes:[change],items:[any,{...am,ext,updatedAt:later}]};
    assert.match(a.importText(incoming),/競合/);
    assert.equal(a.flags.writes,0);
    assert.equal(a.store.get(key),raw(initial));
    assert.deepEqual(a.state(),initial);
    assert.equal(a.el('io').value,raw(incoming));
  }
});

test('取得例外では最後に確認した原文の有無を区別し、未取得の変更後データを案内しない',async()=>{
  const a=open(base);
  a.edit();a.el('note').value='編集中';
  a.store.set(key,raw({...base,extra:1}));a.flags.readError=true;
  a.click('save');
  assert.match(a.el('storageMsg').textContent,/最後に確認した/);
  assert.doesNotMatch(a.el('storageMsg').textContent,/変更後/);
  assert.equal(a.el('note').value,'編集中');
  assert.equal(a.flags.writes,0);
  await a.click('exp');
  assert.equal(a.flags.copied,raw(base));
  const empty=open();
  empty.flags.readError=true;empty.importText(base);
  for(const b of [empty,open(base,undefined,{readError:true})]){
    assert.ok(b.run('loadBlocked'));
    assert.match(b.el('storageMsg').textContent,/書き出せません/);
    assert.doesNotMatch(b.el('storageMsg').textContent,/救出できます|変更後|最後に確認した/);
    await b.click('exp');
    assert.equal(b.flags.copied,undefined);
    assert.equal(b.flags.writes,0);
  }
});
