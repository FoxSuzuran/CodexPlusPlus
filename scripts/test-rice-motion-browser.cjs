// 在独立页面回放高频拖动、可见性变化、请求推送和动画收尾。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const folder = path.resolve(__dirname, "../tools/rice-maid-pet");
const image = "data:image/webp;base64," + fs.readFileSync(path.join(folder, "assets/rice-maid-sequence.webp")).toString("base64");

async function replay(browser, file, before) {
  const page = await browser.newPage({ viewport:{width:1280,height:960}, reducedMotion:"no-preference" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    await page.setContent(`<main>${"<div><span>reply</span></div>".repeat(1500)}</main>`);
    const source = fs.readFileSync(file,"utf8");
    const result = await page.evaluate(async ({source,image}) => {
      const storage = new Map(), timers = new Set(), dispose = [], menus = [];
      let calls = 0, count = 0, writes = 0, push, hidden = false, sequence;
      Object.defineProperty(document,"hidden",{get:()=>hidden});
      const toggle = value => { hidden = value; document.dispatchEvent(new Event("visibilitychange")); };
      const frame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
      const ctx = {
        config:{}, asset:()=>image, fail:error=>{ throw error; }, onScan:()=>{},
        registerMenuItem:entry=>menus.push(entry), effect:fn=>dispose.push(fn()),
        storage:{get:(key,fallback)=>storage.get(key)??fallback, set:(key,value)=>{
          if (key==="position") writes++;
          storage.set(key,value);
        }},
        setTimeout(fn,delay){
          const job = {fn,delay};
          timers.add(job);
          return ()=>timers.delete(job);
        },
        listen(node,type,fn){
          node.addEventListener(type,fn);
          dispose.push(()=>node.removeEventListener(type,fn));
        },
        backend:{
          on(type,fn){ push=fn; },
          async call(){ calls++; return {epoch:"fixture",count}; },
        },
      };
      new Function("codexPlus",source)({ extension:setup=>setup(ctx) });
      const root = document.getElementById("codex-plus-ext-rice-maid-pet");
      const pet = root.querySelector("button");
      await root.querySelector("img").decode();
      await frame();
      const breathe = root.getAnimations({subtree:true}).some(a=>a.animationName==="rice-maid-pet-breathe");
      const start = root.getBoundingClientRect();
      const fire = (type,x,y) => pet.dispatchEvent(new PointerEvent(type,{
        pointerId:1, isPrimary:true, button:0, clientX:x, clientY:y, bubbles:true,
      }));
      // Synthetic pointer events cannot acquire OS capture.
      pet.setPointerCapture=()=>{};
      const observer = new MutationObserver(()=>{});
      observer.observe(root,{attributes:true});
      const take = name=>observer.takeRecords().filter(r=>r.attributeName===name).length;
      for (let i=0;i<100;i++) window.dispatchEvent(new Event("resize"));
      const resizeWrites = writes;
      writes = 0;
      observer.takeRecords();
      fire("pointerdown",1000,620);
      for (let i=1;i<=480;i++) fire("pointermove",1000-i,620-i/2);
      const burst = observer.takeRecords();
      await frame();
      const dragged = root.getBoundingClientRect();
      const offset = [Math.round(start.left-dragged.left),Math.round(start.top-dragged.top)];
      const hit = document.elementFromPoint(dragged.left+20,dragged.top+20) === pet;
      fire("pointermove",500,360);
      fire("pointerup",500,360);
      pet.click();
      await frame();
      const position = storage.get("position");
      const final = root.getBoundingClientRect();
      const exact = Math.abs(final.left-position.x)<0.02 && Math.abs(final.top-position.y)<0.02 &&
        Math.round(start.left-final.left)===500 && Math.round(start.top-final.top)===260;
      const run = async delay=>{
        const timer = [...timers].find(t=>t.delay===delay);
        if (!timer) return false;
        timers.delete(timer);
        await timer.fn();
        await Promise.resolve();
        return true;
      };
      observer.takeRecords();
      for(let i=0;i<100;i++) push({epoch:"fixture",count});
      const duplicates = take("data-request-count");
      toggle(true);
      const hiddenTimers = timers.size;
      const previous = calls;
      for(let i=0;i<8;i++) await run(15000);
      const hiddenCalls = calls-previous;
      count=3;
      push({epoch:"fixture",count});
      count=5;
      toggle(false);
      await frame();
      const resumed = {bites:Number(root.dataset.bites),timers:timers.size,phase:root.dataset.phase};
      push({epoch:"fixture",count:++count});
      sequence = [root.dataset.frame];
      for (let i=0;i<12;i++) {
        const timer=[...timers].find(t=>t.delay<15000);
        if (!timer) break;
        await run(timer.delay);
        sequence.push(root.dataset.frame);
      }
      menus[0].onChange(false);
      const disabledTimers = timers.size;
      menus[0].onChange(true);
      await frame();
      const bites = Number(root.dataset.bites);
      fire("pointerdown",700,400);
      fire("pointermove",710,425);
      dispose.reverse().forEach(fn=>fn());
      toggle(true); toggle(false);
      await frame();
      observer.disconnect();
      return {resizeWrites, styles:burst.filter(r=>r.attributeName==="style").length,
        dragging:burst.filter(r=>r.attributeName==="data-dragging").length, offset, hit, exact, writes,
        duplicates, hiddenTimers, hiddenCalls, resumed, sequence, disabledTimers, bites, breathe,
        clean:!timers.size && !root.isConnected};
    },{source,image});
    console.log(JSON.stringify({before,...result}));
    assert.deepEqual(errors,[]);
    assert.deepEqual(result.offset,[480,240]);
    assert.ok(result.hit && result.exact && result.clean && result.breathe);
    assert.equal(result.writes,2);
    assert.equal(result.bites,6);
    assert.deepEqual(result.sequence,["1","2","3","4","5","6","7","8","9","10","11","0","0"]);
    if (before) {
      // 前三次移动尚未越过 4 px 的拖动阈值。
      assert.equal(result.dragging,477);
      assert.equal(result.hiddenCalls,8);
    } else {
      assert.ok(result.resizeWrites<=1);
      assert.equal(result.dragging,1);
      assert.equal(result.styles,0);
      assert.equal(result.duplicates,0);
      assert.equal(result.hiddenTimers+result.hiddenCalls+result.disabledTimers,0);
      assert.deepEqual(result.resumed,{bites:5,timers:1,phase:"idle"});
    }
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({channel:"msedge",headless:true});
  try {
    if(process.env.RICE_BEFORE) await replay(browser,process.env.RICE_BEFORE,true);
    if(!process.env.RICE_BASELINE_ONLY) await replay(browser,process.env.RICE_SCRIPT || path.join(folder,"renderer.js"),false);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
