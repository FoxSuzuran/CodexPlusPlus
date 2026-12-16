// 独立 Edge 页面，比较缓存草稿、输入和上下文读数。宿主读数仅使用合成数据。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const folder = path.join(process.env.APPDATA, "Codex++/user_scripts");
const keyA = "00000001-1111-2222-3333-444444444444";
const keyB = "00000002-1111-2222-3333-444444444444";
const read = (before, name, override) => fs.readFileSync(before
  ? path.join(process.env.MOTION_BASELINE, name)
  : override || path.join(folder, name), "utf8");

async function editors(page, before) {
  const source = read(before,"market-bennett-ui-improvements.js",process.env.BENNETT_SCRIPT);
  const start = source.indexOf('  "slash-menu-polish"() {');
  const end = source.indexOf("\n  },",start);
  assert.ok(start>0 && end>start);
  await page.setContent(`<main data-app-shell-active-page="false" hidden>
      <div contenteditable="true" class="ProseMirror"><p>　<span>/draft</span></p></div></main>
    <main data-app-shell-active-page="true">
      <div contenteditable="true" class="ProseMirror"><p>正文${"<span>abcdefghij</span>".repeat(4000)}</p></div></main>`);
  await page.evaluate(feature=>{
    const queries = document.querySelectorAll.bind(document);
    const editors = [...queries(".ProseMirror")];
    const get = Object.getOwnPropertyDescriptor(Node.prototype,"textContent").get;
    let reads=0,scans=0,lists=0;
    for(const editor of editors) Object.defineProperty(editor,"textContent",{
      get(){ reads++; return get.call(this); },
    });
    document.querySelectorAll = selector=>{
      if (selector==='.ProseMirror[contenteditable="true"]') lists++;
      if (selector==='[data-composer-overlay-floating-ui="true"]') scans++;
      return queries(selector);
    };
    const methods = new Function(`return ({${feature}})`)();
    const stop = methods["slash-menu-polish"]();
    window.replay = {
      editors, stop,
      take(){
        const result={reads,scans,lists};
        reads=scans=lists=0;
        return result;
      }
    };
  },source.slice(start,end+4));
  const take = ()=>page.evaluate(()=>window.replay.take());
  await page.clock.runFor(1500);
  await take();
  await page.clock.runFor(5000);
  const cached = await take();
  const timing = await page.evaluate(()=>{
    const editor = window.replay.editors[1];
    const times=[];
    for (let pass=0;pass<9;pass++) {
      const start=window.realNow();
      for (let i=0;i<100;i++) {
        editor.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:i%2===0}));
      }
      if (pass>1) times.push(window.realNow()-start);
    }
    return times.sort((a,b)=>a-b)[3];
  });
  const input = await take();
  assert.ok(timing>0,"input timing uses the real monotonic clock");
  const activate = index=>page.evaluate(index=>{
    window.replay.editors.forEach((editor,i)=>{
      editor.parentElement.hidden = i!==index;
      editor.parentElement.dataset.appShellActivePage = String(i===index);
    });
    window.replay.editors[index].focus();
  },index);
  await activate(0);
  await page.clock.runFor(1200);
  const focused = await take();
  assert.ok(focused.scans>=3,"the cached slash query should wake up");
  await activate(1);
  await page.clock.runFor(1000);
  await take();
  await page.clock.runFor(1000);
  const returned = await take();
  await page.evaluate(()=>{
    const editor=window.replay.editors[1];
    editor.innerHTML="<p><br></p><p>\n <strong>　</strong><span>/</span><em>test</em></p>";
    editor.dispatchEvent(new InputEvent("input",{bubbles:true}));
  });
  await page.clock.runFor(800);
  const nested = await take();
  assert.ok(nested.scans>=2);
  await page.evaluate(()=>window.replay.stop());
  await take();
  await page.clock.runFor(1500);
  assert.deepEqual(await take(),{reads:0,scans:0,lists:0});
  if (before) {
    assert.ok(cached.lists>=19 && input.reads===900);
  } else {
    assert.equal(cached.lists+cached.scans+returned.scans+input.reads+focused.lists,0);
  }
  return {cached,input,focused,returned,nested,msPer100:Number(timing.toFixed(3))};
}

async function meter(page,before) {
  const script = read(before,"market-codex-context-used-meter.js",process.env.CONTEXT_SCRIPT)
    .replace("  restoreLegacyCaptureHooks();",`
      scanAppSignalContextUsage = id => {
        tally.signals++;
        if (id===other) tally.other++;
        return !id || !tally.available ? null :
          parseStatusContextUsageObject({usedTokens:tally.amount,contextWindow:1000},"app-signal",id);
      };
      scanStatusReactContextUsage = id => {
        tally.status++;
        return tally.allowBackup ? parseStatusContextUsageObject(
          {usedTokens:99,contextWindow:1000},"status",id) : null;
      };
      scanWindowForContextUsage = () => {tally.windows++;return null};
      const install = ensureRoot;
      ensureRoot = () => {tally.mounts++;return install()};
      restoreLegacyCaptureHooks();`);
  assert.ok(script.includes("tally.signals++"));
  await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:`
    <aside><button data-app-action-sidebar-thread-id="local:${keyB}"></button></aside>
    <main data-app-shell-active-page="true"><div class="thread-scroll-container">
      <div data-turn-key="turn">reply</div><div data-above-composer-conversation-id="local:${keyA}"></div>
      </div><div data-codex-composer-root></div></main><header></header>`}));
  await page.goto("https://fixture.invalid/");
  await page.evaluate(({script,other})=>{
    const tally=window.tally={signals:0,status:0,windows:0,mounts:0,other:0,amount:120,available:true,allowBackup:false};
    window.setHidden=value=>{
      Object.defineProperty(document,"hidden",{value,configurable:true});
      document.dispatchEvent(new Event("visibilitychange"));
    };
    new Function("location","tally","other",script)({href:"app://-/index.html"},tally,other);
  },{script,other:keyB});
  const take = ()=>page.evaluate(()=>{
    const state = window.__codexContextMeter.getState();
    const {signals,status,windows,mounts,other}=window.tally;
    Object.assign(window.tally,{signals:0,status:0,windows:0,mounts:0,other:0});
    return {signals,status,windows,mounts,other,used:state.lastReading?.used,active:state.activeConversationId};
  });
  await page.clock.runFor(61000);
  const active = await take();
  assert.equal(active.used,120);
  assert.equal(active.active,keyA);
  await page.evaluate(()=>{ window.tally.amount=150;window.tally.allowBackup=true; });
  // Sample immediately at the 65s poll, before later UI mutations can refresh the reading.
  await page.clock.runFor(4000);
  const stale = await take();
  await page.evaluate(()=>{ window.setHidden(true);window.tally.amount=180;window.tally.allowBackup=false; });
  for(let i=0;i<20;i++){
    await page.evaluate(()=>document.querySelector("header").append(document.createElement("span")));
    await page.clock.runFor(550);
  }
  const hidden = await take();
  assert.equal(hidden.used,180);
  assert.ok(hidden.other>=2,"known conversations must continue to be sampled");
  await page.evaluate(id=>{
    document.querySelector("[data-above-composer-conversation-id]").dataset.aboveComposerConversationId=`local:${id}`;
    window.setHidden(false);
  },keyB);
  await page.clock.runFor(120);
  const resumed=await take();
  await page.evaluate(()=>{ window.tally.available=false; window.tally.allowBackup=true; });
  await page.clock.runFor(5500);
  const fallback=await take();
  assert.equal(fallback.used,99);
  await page.clock.runFor(12000);
  await take();
  await page.evaluate(()=>{
    const trigger = document.querySelector("main [data-codex-composer-root]");
    trigger.setAttribute("data-codex-intelligence-trigger","true");
  });
  await page.clock.runFor(90);
  const wake = await take();
  await page.evaluate(()=>{
    window.__codexContextMeter.destroy();
    window.setHidden(true);
    window.setHidden(false);
  });
  await page.clock.runFor(6000);
  assert.equal(await page.evaluate(()=>window.tally.mounts),0);
  if (before) {
    assert.ok(active.windows>=12 && hidden.mounts>=20);
    assert.ok(active.mounts>80);
    assert.equal(stale.used,99);
  } else {
    assert.ok(active.mounts<=27);
    assert.equal(wake.mounts,1);
    assert.equal(active.windows+active.status+hidden.mounts,0);
    assert.equal(stale.used,150);
    assert.equal(resumed.active,keyB);
    assert.equal(resumed.mounts,1);
  }
  for (const row of [active,hidden,resumed]) delete row.active;
  return {active,stale:stale.used,hidden,resumed,fallback:fallback.used};
}

async function cachedUsage(page) {
  const source = read(false,"market-codex-context-used-meter.js",process.env.CONTEXT_SCRIPT);
  const script = source.replace("  restoreLegacyCaptureHooks();",`
    const sample = amount => amount === null ? null :
      parseStatusContextUsageObject({usedTokens:amount,contextWindow:1000},"fixture",key);
    scanAppSignalContextUsage = id => id===key ? sample(test.signal) : null;
    scanStatusReactContextUsage = () => {test.status++;return sample(test.backup)};
    scanWindowForContextUsage = () => {test.windows++;return null};
    restoreLegacyCaptureHooks();`);
  assert.ok(script.includes("test.status++"));
  await page.setContent(`<main data-app-shell-active-page="true">
    <div class="thread-scroll-container"><div data-turn-key="turn">reply</div>
      <div data-above-composer-conversation-id="local:${keyA}"></div></div>
    <div data-codex-composer-root></div></main>`);
  const result = await page.evaluate(({script,key,other})=>{
    const marker=document.querySelector("[data-above-composer-conversation-id]");
    const test={signal:null,backup:null,status:0,windows:0,released:0,subscriptions:0};
    const calls=[], cleanup=[];
    let entry={measurementVersion:1,cached:id=>{
      calls.push(id);
      return {contextTokens:id===key?234:410,modelContextWindow:1000,stale:false};
    }};
    window.__codexPlusUserScripts={currentKey:"fixture",registerCleanup:fn=>cleanup.push(fn)};
    window.codexPlus={extension:fn=>{
      test.subscriptions++;
      const handle={get:name=>{if(name!=="codexpp.usage")throw Error(name);return entry;},
        dispose(){ test.released++; }};
      fn(handle);
      return handle;
    }};
    new Function("location","key","test",script)({href:"app://-/index.html"},key,test);
    const api=window.__codexContextMeter;
    const readNow=()=>{
      api.refresh();
      const reading=api.getState().lastReading;
      return reading ? [reading.used, reading.source] : null;
    };
    const fresh=readNow();
    const fallbackWork=test.status+test.windows;
    const reads=calls.length;
    test.signal=345;
    const native=readNow();
    if(calls.length!==reads)throw Error("signal should bypass the cache");
    test.signal=null;
    const service=entry;
    entry={measurementVersion:1,cached:()=>({contextTokens:222,modelContextWindow:1000,stale:true})};
    test.backup=530;
    const backup=readNow();
    test.backup=null;
    entry=service;
    window.switchProbe={api,test,cleanup,marker,readNow,calls,set:v=>{entry=v;},service};
    return {fresh,native,backup,fallbackWork};
  },{script,key:keyA,other:keyB});
  assert.deepEqual(result,{fresh:[234,"codexpp.usage"],native:[345,"fixture"],backup:[530,"fixture"],fallbackWork:0});
  const change = async id=>{
    await page.evaluate(id=>{window.switchProbe.marker.dataset.aboveComposerConversationId=id;},id);
    await page.clock.runFor(100);
    return page.evaluate(()=>window.switchProbe.readNow());
  };
  assert.deepEqual(await change(keyB),[410,"codexpp.usage"]);
  await page.evaluate(()=>{window.switchProbe.calls.length=0;});
  assert.equal(await change("remote:"+keyB),null);
  assert.equal(await page.evaluate(()=>window.switchProbe.calls.length),0);
  await page.evaluate(()=>window.switchProbe.set({measurementVersion:1,cached:()=>({
    contextTokens:227,modelContextWindow:1000,stale:true
  })}));
  assert.deepEqual(await change("local:"+keyB),[227,"codexpp.usage (last confirmed)"]);
  const end=await page.evaluate(()=>{
    const {set,service,readNow,test,api,cleanup}=window.switchProbe;
    const invalid=[];
    for(const v of [null,{measurementVersion:2,cached:service.cached},
      {measurementVersion:1,cached(){throw Error("offline")}},
      ...[-1,0.1,1001,NaN,null].map(contextTokens=>({measurementVersion:1,
        cached:()=>({contextTokens,modelContextWindow:1000,stale:false})}))]){
      set(v);
      invalid.push(readNow());
    }
    set(service);
    const recovered=readNow();
    cleanup.reverse().forEach(fn=>fn());
    api.destroy();
    api.refresh();
    return {invalid,recovered,subscriptions:test.subscriptions,released:test.released,
      nodes:document.querySelectorAll("#codex-context-meter").length};
  });
  assert.deepEqual(end,{invalid:Array(8).fill(null),recovered:[410,"codexpp.usage"],subscriptions:1,released:1,nodes:0});
  return {fresh:true,native:true,remoteIsolated:true,invalidIgnored:end.invalid.length,recovered:true};
}

(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    for (const before of process.env.MOTION_BASELINE ? [true,false,false,true] : [false]) {
      for (const replay of before ? [editors,meter] : [editors,meter,cachedUsage]) {
        const page=await browser.newPage();
        const errors=[];
        page.on("pageerror",e=>errors.push(e.message));
        const time=Date.UTC(2026,0,1);
        if (replay===editors) await page.evaluate(()=>{window.realNow=performance.now.bind(performance);});
        await page.clock.install({time});
        await page.clock.pauseAt(time+60000);
        console.log(JSON.stringify({before,test:replay.name,...await replay(page,before)}));
        assert.deepEqual(errors,[]);
        await page.close();
      }
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
