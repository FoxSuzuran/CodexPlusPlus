// 运行真实按钮、菜单、布局和事件代码。只在隔离页面使用合成会话，不执行删除或导出。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const current = path.join(__dirname, "../assets/inject/renderer-inject.js");
const baseline = process.env.RAIL_BASELINE;
function runtime(filename) {
  const source = fs.readFileSync(filename, "utf8");
  const nativeStyle = source.slice(source.indexOf("  const nativeSessionActionStyleAttributes ="),
    source.indexOf("  function sessionRowActionItems("));
  assert.ok(nativeStyle.includes("function syncNativeSessionActionStyle"));
  return nativeStyle + "\n" + [
    "actionGroupFromRow", "nativeActionButtonsFromRow", "syncActionGroupLayout", "syncActionGroupLayouts",
    "syncActionGroupsLayout", "removeActionGroups", "closeSessionMoreMenu", "disposeSessionMoreMenu",
    "sessionInlineActionsMissing", "pruneSessionMoreMenus", "pruneRemovedSessionActions",
    "closeSessionMoreMenus", "installSessionMoreMenuKeydown", "toggleSessionMoreMenu",
    "installSessionMoreMenuAutoClose", "installActionButtonEvents",
    "sessionActionStrokeIconSvg", "trashIconSvg", "ellipsisIconSvg", "configureSvgActionButton",
    "isSafeCodexPlusSvgMarkup", "sessionRowActionIconMarkup", "escapeHtml",
    "createSessionMoreMenuItem", "appendCodexPlusExtensionRowActions",
    ...(source.includes("function refreshActionButton(") ? ["refreshActionButton"] : []),
    "sessionRefFromRow", "sessionRowActionContext", "isClientNewThreadId", "normalizedCodexThreadUuid",
    "attachButton", "tryAttachButton", "refreshExtensionSessionRows",
  ].map(name => {
    const match = source.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, "m"));
    assert.ok(match, name);
    return match[0];
  }).join("\n");
}

async function replay(browser, before, size) {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  const layoutCount = async () => (await session.send("Performance.getMetrics"))
    .metrics.find(m => m.name==="LayoutCount").value;
  try {
    const row = i => `<div class="row" data-app-action-sidebar-thread-id="local:00000000-1111-2222-3333-${String(i).padStart(12,"0")}">
      <span class="title">Thread ${i}</span>
      <span>${"<span> </span>".repeat(22)}</span>
      <button class="native ${i%2 ? "regular" : "pinned"}" aria-label="Pin thread" data-uniform></button></div>`;
    await page.setContent(`<style>
      aside {width:320px;max-height:820px;overflow:auto}
      .row {height:30px;position:relative;box-sizing:border-box;padding-left:28px}
      .title {max-width:var(--codex-session-title-max-width);overflow:hidden;display:inline-block}
      .row > .native {position:absolute;right:6px;top:4px;width:20px;height:20px}
      .actions {display:flex;position:absolute;right:var(--codex-session-actions-right,28px);top:4px}
      .actions button {width:22px;height:20px}
      .menu {position:fixed;top:0;left:330px}
    </style><aside>${Array.from({length:size},(_,i)=>row(i)).join("")}</aside>
    <main>${"<div><span>reply</span></div>".repeat(1500)}</main>`);
    await page.evaluate(source=>{
      const callbacks = [], events = [], mounted = new WeakSet();
      let parses = 0;
      const parse = DOMParser.prototype.parseFromString;
      DOMParser.prototype.parseFromString = function (...args) {
        parses++;
        return parse.apply(this, args);
      };
      let items=[], menuQueries=0, styleScans=0, hostLookups=0, cleanups=0, scheduled=0, notifications=0;
      let firstGroup, firstButton;
      const query=document.querySelectorAll.bind(document);
      document.querySelectorAll=selector=>{
        if (selector===".menu") menuQueries++;
        if (selector===".action") styleScans++;
        return query(selector);
      };
      const rows=()=>Array.from(query(".row"));
      const helpers = {
        selectors:{threadTitle:".title"}, actionGroupClass:"actions", moreButtonClass:"more",
        actionButtonClass:"action", moreMenuClass:"menu", codexActionGroupVersion:"fixture",
        setTimeout(fn){scheduled++;callbacks.push(fn);return scheduled;},
        sessionRows:rows, sessionRowActionItems:()=>items,
        sessionHostIdFromRow(row){hostLookups++;return row.dataset.host;},
        installMoreButtonEvents(row,button,fn){button.addEventListener("click",fn);},
        sessionActionIconStrokeWidth:"1.05",
        stopActionButtonEvent(){}, releaseDeleteFocus(){}, showActionButtonTooltip(){}, hideActionButtonTooltip(){},
        positionSessionMoreMenu(){}, updateSessionMoreMenuDirection(){},
        runCodexPlusExtensionCallback:(key,method,fn)=>({ok:true,value:fn()}),
        markCodexPlusExtensionNode(node){node.dataset.codexPlusExt="test";},
        archivedPageRows:()=>[],attachArchivedPageDeleteButton(){},
      };
      const api=new Function(...Object.keys(helpers),`${source}
        return {refreshExtensionSessionRows,pruneRemovedSessionActions,closeSessionMoreMenus,trashIconSvg,sessionRowActionIconMarkup};`)(...Object.values(helpers));
      const observer=new MutationObserver(records=>{
        notifications++;
        api.pruneRemovedSessionActions(records);
      });
      observer.observe(document.body,{childList:true,subtree:true});
      const inline={id:"delete",label:"D",icon:api.trashIconSvg(),placement:"inline",onMount:({button})=>mounted.add(button),onActivate:({row,button,session_id,title})=>{
        events.push({connected:button.isConnected,matched:row.contains(button),mounted:mounted.has(button),session_id,title});
      }};
      const more={id:"export",label:"E"};
      const menuLabels=menu=>Array.from(menu?.children||[],item=>
        item.querySelector(".codex-session-more-menu-icon + span")?.textContent ?? item.textContent).join(",");
      window.reloadTest={
        replaceActions(){
          const [row,other]=rows();
          row.dataset.host="local";
          other.dataset.host="remote";
          let activated="";
          const show=(label,action=inline)=>{
            items=[action,{...more,label,onActivate(){activated=label;}},
              {id:"custom",render({container,host_id}){
                container.dataset.host=host_id;
                container.textContent=host_id;
                return ()=>cleanups++;
              }},
              {id:"local",localOnly:true,label:"L"}];
            api.refreshExtensionSessionRows();
          };
          show("A");
          const button=row.querySelector(".more");
          const menu=row.querySelector(".actions").__codexSessionMoreMenu;
          const labels=()=>[menuLabels(menu),menuLabels(other.querySelector(".actions").__codexSessionMoreMenu)];
          const start=labels();
          button.click();
          const opened=!menu.hidden;
          const previousCleanups=cleanups;
          show("B");
          const updated=labels();
          const closed=menu.hidden && button.getAttribute("aria-expanded")==="false";
          const disposed=cleanups-previousCleanups;
          button.click();
          menu.firstElementChild.click();
          row.dataset.host="remote";
          api.refreshExtensionSessionRows();
          const latest=menuLabels(menu);
          const stable=button.isConnected && menu.isConnected;
          let hits=0;
          show("D",{...inline,onActivate(){hits++;}});
          row.querySelector('[data-codex-plus-row-action="delete"]').click();
          items=[];
          api.refreshExtensionSessionRows();
          return {start,opened,updated,closed,disposed,stable,latest,activated,hits,cleanups};
        },
        async refresh(mode) {
          if (mode==="attach") items=[inline,more];
          if (mode==="rebuild") items=[inline,more,{id:"move",label:"M"}];
          if (mode==="dispose") items=[];
          parses=scheduled=menuQueries=styleScans=hostLookups=notifications=0;
          const t=performance.now();
          api.refreshExtensionSessionRows();
          const syncMs=performance.now()-t;
          await Promise.resolve();
          while(callbacks.length){
            callbacks.shift()();
            await Promise.resolve();
          }
          const ms=performance.now()-t;
          if (mode==="attach") {
            firstGroup=document.querySelector(".actions");
            firstButton=document.querySelector('[data-codex-plus-row-action="delete"]');
          }
          return {
            preserved:firstGroup?.isConnected && firstButton?.isConnected,
            labels:menuLabels(document.querySelector(".menu")),
            syncMs:+syncMs.toFixed(2),ms:+ms.toFixed(2),scheduled,menuQueries,hostLookups,notifications,cleanups,
            parses,styleScans,wrongStyle:rows().filter((row,i)=>row.querySelector(".actions") &&
              !row.querySelector(".actions .action")?.classList.contains(i%2 ? "regular" : "pinned")).length,
            icons:query('[data-codex-plus-row-action="delete"] svg').length,
            groups:query(".actions").length,menus:query(".menu").length,
            stable:query('.actions[data-codex-action-layout-stable="true"]').length,
            failures:window.__codexSessionDeleteAttachButtonFailures?.length||0,
          };
        },
        interact(){
          const changedIcon = inline.icon.replace("<path", "<unknown");
          if (!api.sessionRowActionIconMarkup(changedIcon).includes("&lt;svg")) throw Error("changed SVG was not checked");
          const [row,other]=rows();
          const changed="00000000-1111-2222-3333-555555555555";
          row.dataset.appActionSidebarThreadId="local:"+changed;
          row.querySelector(".title").textContent="rebuilt";
          row.querySelector('[data-codex-plus-row-action="delete"]').click();
          const changes=new MutationObserver(()=>{});
          changes.observe(document.body,{attributes:true,subtree:true,attributeFilter:["aria-expanded","hidden"]});
          row.querySelector(".more").click();
          const openWrites=changes.takeRecords().length;
          const first=query(".menu:not([hidden])").length;
          other.querySelector(".more").click();
          const second=query(".menu:not([hidden])").length;
          window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));
          const restored=document.activeElement===other.querySelector(".more");
          const closed=query(".menu:not([hidden])").length;
          changes.disconnect();
          return {first,second,closed,restored,openWrites,events,changed};
        },
      };
    },runtime(before?baseline:current));
    const results={before,size};
    for (const stage of ["attach","stable","rebuild","dispose"]) {
      const start=await layoutCount();
      const row=await page.evaluate(mode=>window.reloadTest.refresh(mode),stage);
      row.layouts=(await layoutCount())-start;
      assert.equal(row.failures,0);
      assert.equal(row.groups,stage==="dispose"?0:size);
      assert.equal(row.menus,row.groups);
      assert.equal(row.stable,row.groups);
      if (!before) {
        assert.equal(row.icons,row.groups);
        assert.equal(row.parses,stage==="attach"?1:0,"validate the same SVG once across all rows");
        assert.ok(row.layouts<=10,JSON.stringify(row));
        assert.ok(row.menuQueries<=3);
        assert.equal(row.wrongStyle,0);
        assert.ok(row.styleScans<=1);
        assert.equal(row.scheduled,0,"mounted buttons must not be replaced by delayed clones");
        assert.equal(row.hostLookups,0);
      }
      if (before && stage==="attach" && runtime(baseline).includes("function refreshActionButton(")) assert.ok(row.layouts>size);
      results[stage]=row;
      if (stage==="rebuild") {
        if (!before) {
          assert.equal(row.preserved,true);
          assert.equal(row.labels,"E,M");
          assert.equal(row.layouts,0);
        }
        const {first,second,closed,restored,events,changed,openWrites}=await page.evaluate(()=>window.reloadTest.interact());
        assert.deepEqual([first,second,closed,restored],[1,1,0,true]);
        assert.equal(events.length,1);
        assert.equal(events[0].session_id,changed);
        assert.equal(events[0].title,"rebuilt");
        results.openWrites=openWrites;
        if (!before) {
          assert.ok(events[0].connected && events[0].matched && events[0].mounted);
          assert.equal(openWrites,2);
        }
      }
    }
    if (!before && size===77) {
      assert.deepEqual(await page.evaluate(()=>window.reloadTest.replaceActions()), {
        start:["A,local,L","A,remote"],opened:true,updated:["B,local,L","B,remote"],closed:true,
        disposed:size,stable:true,latest:"B,remote",activated:"B",hits:1,cleanups:3*size+1,
      });
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify(results));
  } finally {await session.detach(); await page.close();}
}

(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    for(const size of [77,160]){
      for(const before of baseline?[true,false,false,true]:[false]) await replay(browser,before,size);
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
