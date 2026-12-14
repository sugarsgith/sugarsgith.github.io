// 任意のブラウザ試験。Playwright のある環境で node scripts/test-taicho-browser.js [画像出力先]
// WebKit を使う場合は WEBKIT_PATH にローカルの Playwright WebKit 実行ファイルを指定する。
// ループバックの一時ポートで体調ログの公開資材のみを配信。テストごとに空のブラウザを使用。
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {chromium,webkit}=require('playwright');
const images=process.argv[2];
const types={html:'text/html; charset=utf-8',js:'application/javascript',webmanifest:'application/manifest+json',png:'image/png'};
let disconnect=false;
const server=http.createServer((req,res)=>{
  if(disconnect){req.socket.destroy();return}
  const file=req.url==='/taicho/'?'/taicho/index.html':req.url;
  if(!/^\/taicho\/(index\.html|sw\.js|manifest\.webmanifest|icons\/[a-z0-9-]+\.png)$/.test(file)){
    res.writeHead(404);res.end();return;
  }
  res.setHeader('Content-Type',types[file.split('.').pop()]);
  res.end(fs.readFileSync(path.join(__dirname,'..',file)));
});
async function exercise(browser,url,theme){
  const ctx=await browser.newContext({viewport:{width:390,height:844},colorScheme:theme,locale:'ja-JP',timezoneId:'Asia/Tokyo',isMobile:true,hasTouch:true,deviceScaleFactor:1});
  // 30日表示の先頭を必ず 11/15 にして、左下の目盛と日付の重なりを検査する。
  await ctx.clock.setFixedTime(new Date('2026-12-14T03:00:00Z'));
  const errors=[];
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await ctx.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{
      if(window.denyCopy)throw Error('denied');
      window.fakeCopy=t;
    }}});
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(5000);
  const click=s=>page.locator(s).click();
  const shot=async name=>{
    if(!images)return;
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:path.join(images,'taicho-'+name+'-'+theme+'.png'),fullPage:true});
  };
  const storage=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('taicho-log-v2')));
  await page.goto(url);
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await click('#tabs [data-m="am"]');
  await click('#save');
  assert.equal(await storage(),null);
  await click('#mood [data-v="1"]');await click('#energy [data-v="0"]');
  await page.fill('#awake','30');
  await click('#done [data-k="食事"]');await click('#se [data-k="その他"]');
  await page.fill('#note','架空のテスト記録');
  await click('#save');
  const morning=(await storage()).items[0];
  assert.equal(await page.getByRole('heading',{name:'感じた不調や副作用',exact:true}).count(),1);
  assert.equal(morning.sleep,7.5);
  await page.reload();
  await click('#tabs [data-m="am"]');
  assert.equal(await page.inputValue('#awake'),'30');
  await page.fill('#awake','');await click('#save');
  assert.equal((await storage()).items[0].sleep,8);
  await click('#tabs [data-m="pm"]');await click('#energy [data-v="1"]');await click('#save');
  await click('#tabs [data-m="any"]');await click('#mood [data-v="0"]');
  await page.fill('#note','架空の再試行');
  await page.evaluate(()=>{
    window.originalSetItem=Storage.prototype.setItem;
    Storage.prototype.setItem=()=>{throw new DOMException('quota','QuotaExceededError')};
  });
  await click('#save');
  assert.equal(await page.inputValue('#note'),'架空の再試行');
  assert.equal((await storage()).items.length,2);
  assert.match(await page.innerText('#storageMsg'),/保存できません/);
  await click('#exp');
  assert.equal(JSON.parse(await page.inputValue('#io')).items.length,2);
  await page.evaluate(()=>{Storage.prototype.setItem=window.originalSetItem});
  await click('#save');
  assert.equal((await storage()).items.length,3);
  await click('#hist button');
  await page.fill('#newmed','架空候補');await click('#addmed');
  await page.fill('#cmed','架空候補');await click('#cadd');
  await click('#exp');await click('#copyExport');
  assert.equal(await page.evaluate(()=>window.fakeCopy),await page.inputValue('#io'));
  await page.evaluate(()=>{window.denyCopy=true});
  await click('#copyExport');
  assert.match(await page.innerText('#iomsg'),/手動/);
  const days=[1,2,4,5,6,12,13,27,29,89,175,179,359,364];
  const items=days.map((offset,i)=>{
    const d=new Date(morning.date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-offset);
    const date=d.toISOString().slice(0,10);
    return {...morning,id:date+'-am',date,mood:(i%5)-2,energy:2-(i%4),sleep:6+i%4,
      sleepAwakeMinutes:undefined,sleepBed:undefined,sleepWake:undefined,wn:i%3,lowneed:i%4===1,
      done:i%2?['入浴','食事']:['食事','外出'],meds:i%3?['架空候補']:[],se:i%2?['その他']:[],note:''};
  });
  await page.fill('#io',JSON.stringify({v:2,items,meds:[]}));
  await click('#imp');await click('#imp');
  assert.equal((await storage()).items.length,items.length+2);
  assert.match(await page.innerText('#iomsg'),/追加0件、更新0件/);
  await page.fill('#io','');await click('#tabs [data-m="am"]');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  assert.ok(await page.evaluate(()=>[...document.querySelectorAll('input,select,textarea')].every(e=>parseFloat(getComputedStyle(e).fontSize)>=16)));
  await shot('input');
  await click('#vt [data-view="sum"]');
  assert.equal(await page.getByRole('heading',{name:'感じた不調や副作用',exact:true}).count(),1);
  for(const period of [7,14,30,90,180,365]){
    await click('#per [data-p="'+period+'"]');
    for(const mode of ['mix','sep']){
      await click('#ov [data-o="'+mode+'"]');
      for(const width of [390,320]){
        await page.setViewportSize({width,height:844});
        const issues=await page.evaluate(async ({width,period,mode})=>{
          await document.fonts.ready;
          const bad=[];
          if(document.documentElement.scrollWidth>width)bad.push('page width');
          const charts=[...document.querySelectorAll('#sumv svg')].filter(e=>e.clientWidth);
          if(charts.length<5)bad.push('missing graphs');
          let checked=0;
          const centers=svg=>[...svg.querySelectorAll('text[text-anchor="middle"]')].map(e=>e.getAttribute('x'));
          const reference=centers(charts[0]).join(',');
          for(const svg of charts){
            if(centers(svg).join(',')!==reference)bad.push('misaligned dates');
            const date=svg.querySelector('text[text-anchor="middle"]');
            if(!date){bad.push('missing date');continue}
            if(date.getAttribute('font-size')!=='10')bad.push('date font');
            if(period===30&&date.lastChild.nodeValue!=='11/15')bad.push('first date');
            if(svg.closest('#s1,#s2')){
              const text=svg.closest('#s1')?'-3':'0';
              const tick=[...svg.querySelectorAll('text[text-anchor="end"]')].find(e=>e.textContent===text);
              if(!tick){bad.push('missing scale '+text);continue}
              const gap=date.getBoundingClientRect().top-tick.getBoundingClientRect().bottom;
              if(gap<8)bad.push(text+' / '+date.lastChild.nodeValue+' gap '+gap+'px');
              checked++;
            }
            const view=svg.viewBox.baseVal;
            let prev=-1;
            for(const label of svg.querySelectorAll('text[text-anchor="middle"]')){
              const box=label.getBBox();
              if(box.x<prev||box.x+box.width>view.width||box.y+box.height>view.height+1)bad.push('date labels');
              prev=box.x+box.width;
            }
            for(const rect of svg.querySelectorAll('rect')){
              const box=rect.getBoundingClientRect(),bounds=svg.getBoundingClientRect();
              if(box.left<bounds.left-.1||box.right>bounds.right+.1||box.top<bounds.top-.1)bad.push('bars');
            }
          }
          if(checked!==(mode==='sep'?3:2))bad.push('missing scale checks');
          return bad;
        },{width,period,mode});
        assert.deepEqual(issues,[],theme+' '+width+'px '+period+' '+mode+' '+issues.join(','));
      }
      await page.setViewportSize({width:390,height:844});
    }
    if(period===7)await shot('summary');
    if(period===30)await shot('month');
    if(period===180&&theme==='light')await shot('weeks');
  }
  // WebKit の setOffline は SW の応答まで遮断するため、ローカルサーバー側で接続を切る。
  const offline=async on=>{
    if(browser.browserType()===webkit)disconnect=on;
    else await ctx.setOffline(on);
  };
  await offline(true);
  await page.reload({waitUntil:'domcontentloaded'});
  await click('#tabs [data-m="am"]');
  await page.fill('#note','架空のオフライン入力');await click('#save');
  await page.reload({waitUntil:'domcontentloaded'});
  await click('#tabs [data-m="am"]');
  assert.equal(await page.inputValue('#note'),'架空のオフライン入力');
  await offline(false);
  const other=await ctx.newPage();
  await other.goto(url);
  await other.click('#tabs [data-m="am"]');
  await other.fill('#note','架空の別画面入力');await other.click('#save');
  await page.fill('#note','編集中');await click('#save');
  assert.match(await page.innerText('#storageMsg'),/再読み込み/);
  assert.equal(await page.inputValue('#note'),'編集中');
  assert.equal((await storage()).items[0].note,'架空の別画面入力');
  await other.close();
  await page.evaluate(()=>localStorage.setItem('taicho-log-v2','{broken\r\n'));
  await page.reload();await click('#exp');await click('#copyExport');
  assert.equal(await page.evaluate(()=>window.fakeCopy),'{broken\r\n');
  assert.ok(await page.isDisabled('#imp'));
  assert.deepEqual(errors,[]);
  await ctx.close();
  console.log(theme,'390px + 320px axes OK');
}
(async()=>{
  if(images)fs.mkdirSync(images,{recursive:true});
  const browser=process.env.WEBKIT_PATH
    ?await webkit.launch({executablePath:process.env.WEBKIT_PATH})
    :await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    for(const theme of ['light','dark'])await exercise(browser,'http://127.0.0.1:'+server.address().port+'/taicho/',theme);
  }finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
