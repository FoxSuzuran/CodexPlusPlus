const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const candidate = process.env.BENNETT_SCRIPT ||
  path.join(process.env.APPDATA,"Codex++/user_scripts/market-bennett-ui-improvements.js");
const previous = process.env.BENNETT_INDEX_BASELINE;

async function run(browser, before) {
  const script = fs.readFileSync(before ? previous : candidate, "utf8");
  const start = script.indexOf('  "settings-search"(api) {');
  const end = script.indexOf("\n  },",start);
  assert.ok(start>=0 && end>start);
  const page=await browser.newPage();
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  try {
    await page.setContent(`<style>aside{width:300px;height:500px}section{height:36px;width:420px}</style>
      <aside class="window-fx-sidebar-surface w-token-sidebar"><div><div>General</div>
        <div class="flex flex-col gap-px"><button aria-current="page">General</button>
          <button>Appearance</button><button>Account</button>
          ${Array.from({length:70},(_,i)=>`<button>Other ${i}</button>`).join("")}
        </div></div></aside>
      <main class="main-surface">
        ${Array.from({length:200},(_,i)=>`<section><div><span class="text-base">Option ${i}</span></div>
          <span>${i===141?"thread-history":`value ${i}`}</span></section>`).join("")}
        <section><section><span class="text-base font-medium">Local nested preference</span></section></section>
      </main>`);
    const result=await page.evaluate(async source=>{
      const counts = {reads:0,comparisons:0,work:0};
      const original = Element.prototype.getBoundingClientRect;
      const contains = Node.prototype.contains;
      Element.prototype.getBoundingClientRect=function(){
        if (this.tagName==="SECTION") counts.reads++;
        return original.call(this);
      };
      Node.prototype.contains=function(other){
        if (this.tagName==="SECTION" && other?.tagName==="SECTION") counts.comparisons++;
        return contains.call(this,other);
      };
      const raf=window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame=fn=>raf(t=>{
        const at=performance.now();
        try {fn(t);} finally {counts.work+=performance.now()-at;}
      });
      const settle=async()=>{await new Promise(raf);await new Promise(raf);};
      const stop=new Function(`return ({${source}})`)()["settings-search"]({log:{info(){}}});
      await settle();
      await settle();
      const input=document.querySelector('[data-codexpp-settings-search] input');
      const query=async value=>{
        input.value=value;
        input.dispatchEvent(new Event("input",{bubbles:true}));
        await settle();
      };
      const lookup=()=>Array.from(document.querySelectorAll(".codexpp-settings-search-result"),node=>node.textContent);
      const groups=()=>Array.from(document.querySelectorAll("aside .gap-px > button")).filter(b=>b.style.display!=="none").map(b=>b.textContent);
      counts.work=counts.comparisons=counts.reads=0;
      const outcomes=[];
      for(const q of ["t","th","thr","thre","threa","thread","thread-","thread-h","thread-hi","thread-his","thread-hist","thread-history"]) {
        await query(q);
        outcomes.push({results:lookup(),nav:groups()});
      }
      const result={...counts,work:+counts.work.toFixed(2),outcomes};
      await query("local nested preference");
      result.nested=lookup();
      await query("nonexistent setting");
      result.empty=lookup().length===0 && groups().length===0;
      await query("thread-history");
      const originalNode=document.querySelectorAll("section")[141];
      const replacement=originalNode.cloneNode(true);
      originalNode.replaceWith(replacement);
      await settle();
      document.querySelector(".codexpp-settings-search-result").click();
      await new Promise(resolve=>setTimeout(resolve,35));
      result.reveal=replacement.hasAttribute("data-codexpp-settings-search-highlight");
      if (!result.reveal) throw Error("did not reveal the rebuilt preference");
      await query("renamed target");
      replacement.lastElementChild.firstChild.data="renamed target";
      await settle();
      result.renamed=lookup();
      const reads=counts.reads;
      document.body.append(document.createElement("footer"));
      await settle();
      result.unrelatedReads=counts.reads-reads;
      const [general,appearance]=document.querySelectorAll("aside .gap-px > button");
      const surface=document.querySelector("main");
      replacement.removeAttribute("data-codexpp-settings-search-highlight");
      const nextSurface=surface.cloneNode(false);
      nextSurface.innerHTML=`<section><div><span class="text-base">Option 141</span></div><span>appearance only</span></section>`;
      const selectPage=(oldPage,newPage,from,to)=>{
        oldPage.removeAttribute("aria-current");
        newPage.setAttribute("aria-current","page");
        from.replaceWith(to);
      };
      selectPage(general,appearance,surface,nextSurface);
      await settle();
      await query("appearance only");
      result.switched=lookup();
      await query("renamed target");
      result.retained=lookup();
      if (result.retained.length===1) {
        document.querySelector(".codexpp-settings-search-result").click();
        await new Promise(resolve=>setTimeout(resolve,40));
        result.wrongPage=!!nextSurface.querySelector("[data-codexpp-settings-search-highlight]");
      }
      selectPage(appearance,general,nextSurface,surface);
      await settle();
      await new Promise(resolve=>setTimeout(resolve,160));
      result.returned=!!surface.querySelector("[data-codexpp-settings-search-highlight]");
      surface.replaceChildren();
      await settle();
      result.deleted=lookup();
      await query("");
      result.restored=groups().length;
      const old=document.querySelector("aside");
      old.remove();
      await settle();
      result.unmounted=!input.isConnected;
      document.body.prepend(old);
      await settle();
      result.recovered=document.querySelectorAll('[data-codexpp-settings-search] input').length;
      stop();
      result.clean=!input.isConnected&&!document.querySelector('[data-codexpp-settings-search-hidden]');
      return result;
    },script.slice(start,end+4));
    const {outcomes,...counts}=result;
    console.log(JSON.stringify({before,...counts}));
    assert.ok(result.restored===73 && result.clean && result.unmounted && result.recovered===1 && result.empty);
    assert.equal(result.nested.length,1);
    assert.deepEqual(outcomes.at(-1),{results:["General > Option 141"],nav:["General"]});
    if (before) {
      assert.ok(result.reads>=2400 && result.comparisons>400000);
    } else {
      assert.equal(result.reads,0);
      assert.equal(result.comparisons,0);
      assert.deepEqual(result.renamed,["General > Option 141"]);
      assert.equal(result.unrelatedReads,0);
      assert.deepEqual(result.switched,["Appearance > Option 141"]);
      assert.deepEqual(result.retained,result.renamed);
      assert.equal(result.wrongPage,false);
      assert.equal(result.returned,true);
      assert.deepEqual(result.deleted,[]);
    }
    assert.deepEqual(errors,[]);
    return outcomes;
  } finally {await page.close();}
}

(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    let expected;
    for(const before of previous?[true,false,false,true]:[false]) {
      const results=await run(browser,before);
      if (expected) assert.deepEqual(results,expected);
      expected=results;
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
