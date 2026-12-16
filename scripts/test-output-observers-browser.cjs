const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const name = "market-bennett-ui-improvements.js";
const installed = process.env.BENNETT_SCRIPT || path.join(process.env.APPDATA,"Codex++/user_scripts",name);

async function replay(browser,before) {
  const source = fs.readFileSync(before ? path.join(process.env.MOTION_BASELINE,name) : installed,"utf8");
  const features = ["render-markdown-preview-math","hide-upgrade-prompts"].map(id=>{
    const start=source.indexOf(`  "${id}"(`);
    const end=source.indexOf("\n  },",start);
    assert.ok(start>=0 && end>start);
    return source.slice(start,end+4);
  }).join(",\n").replace("    async function installForEditor(editor, katex) {",
    "    async function installForEditor(editor, katex) { window.installs++;return;")
    .replace("    function loadNativeKatex() {","    function loadNativeKatex() { return {}; ");
  assert.ok(features.includes("window.installs++"));
  const page = await browser.newPage();
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  try {
    const time=Date.UTC(2026,0,1);
    await page.clock.install({time});
    await page.clock.pauseAt(time+60000);
    await page.setContent(`<aside>${"<button>other</button>".repeat(450)}</aside><main>
      <div data-virtualized-turn><pre><code>${"<span>word </span>".repeat(7500)}</code></pre></div></main>
      <section id="preview"></section><section id="controls"></section>`);
    await page.evaluate(features=>{
      const methods = new Function(`return ({${features}})`)();
      let previews=0,all=0,labels=0;
      window.installs=0;
      const descriptor=Object.getOwnPropertyDescriptor(Node.prototype,"textContent");
      for (const element of document.querySelectorAll("aside button")) {
        Object.defineProperty(element,"textContent",{get(){labels++;return descriptor.get.call(this);}});
      }
      for(const obj of [document,document.documentElement]){
        const query=obj.querySelectorAll.bind(obj);
        obj.querySelectorAll=selector=>{
          if(selector==="[data-editor-search-surface]") previews++;
          if(selector.includes('role="menuitem"')) all++;
          return query(selector);
        };
      }
      const api={log:{warn(){},info(){}}};
      const disposers=Object.values(methods).map(fn=>fn(api));
      window.take = ()=>{
        const counts={previews,all,labels};
        previews=all=labels=0;
        return counts;
      };
      window.stopFeatures=()=>disposers.forEach(fn=>fn());
    },features);
    await page.clock.runFor(300);
    const take=()=>page.evaluate(()=>window.take());
    await take();
    for(let i=0;i<25;i++){
      await page.evaluate(()=>{
        document.querySelector("code").insertAdjacentHTML("beforeend","<span>token</span>".repeat(80));
      });
      await page.clock.runFor(130);
    }
    const rows=await take();
    assert.equal(await page.locator("code span").count(),9500);
    if(before) assert.deepEqual(rows,{previews:25,all:25,labels:11250});
    else assert.deepEqual(rows,{previews:0,all:0,labels:0});
    await page.evaluate(()=>{
      document.querySelector("#controls").innerHTML=`<div><button id="cta">Get Plus</button></div>
        <button id="update" aria-label="Codex update">Upgrade</button>
        <button id="late"><span></span></button>`+"<span>other</span>".repeat(80);
      document.querySelector("#preview").innerHTML=`<nav><ol><li>article.txt</li></ol></nav>
        <section><div data-editor-search-surface><div class="cm-editor"></div></div></section>`;
    });
    await page.clock.runFor(200);
    assert.equal(await page.locator("#cta").isVisible(),false);
    assert.equal(await page.locator("#update").isVisible(),true);
    assert.equal(await page.evaluate(()=>window.installs),0);
    await page.evaluate(()=>{
      document.querySelector("#late span").textContent="Upgrade";
      document.querySelector("nav li").textContent="article.md";
    });
    await page.clock.runFor(200);
    assert.ok(await page.evaluate(()=>window.installs>0));
    const late = !await page.locator("#late").isVisible();
    if(!before) assert.ok(late);
    await take();
    await page.evaluate(()=>document.querySelector("#preview").remove());
    await page.clock.runFor(200);
    assert.ok((await take()).previews>0);
    await page.evaluate(()=>window.stopFeatures());
    await page.clock.runFor(300);
    assert.equal(await page.locator("#cta").isVisible(),true);
    assert.equal(await page.locator("#late").isVisible(),true);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({before,...rows,late,cleanup:true}));
  } finally {await page.close();}
}

(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    if(process.env.MOTION_BASELINE)await replay(browser,true);
    await replay(browser,false);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
