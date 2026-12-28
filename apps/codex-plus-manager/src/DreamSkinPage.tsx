import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Heart, Palette, RefreshCw, Upload } from "lucide-react";
import { AppSelect } from "./AppSelect";
import { appConfirm, appPrompt } from "./app-dialog";
import { t, tf } from "@/i18n";
import "./dream-skin-page.css";

const tabs = ["overview", "community", "market"] as const;
type Tab = typeof tabs[number];
type CommunitySort = "recent" | "popular" | "favorites";
type LocalSort = "default" | "name" | "author";
type Theme = {
  id: string; name: string; key?: string; active?: boolean; builtin?: boolean; hasPreview?: boolean;
  installed?: boolean; updateAvailable?: boolean; applyCompatible?: boolean;
  version?: string; author?: string; authorDisplayName?: string; previewUrl?: string;
  downloadCount?: number; favoriteCount?: number | null; packageBytes?: number;
};
type Result = {
  status: string; message?: string; warning?: string; themes?: Theme[]; items?: Theme[]; pages?: number;
  moduleInstalled?: boolean; sampleInstalled?: boolean; enabled?: boolean; paused?: boolean;
  enhancementsEnabled?: boolean; activeName?: string; savedForNextLaunch?: boolean; restartRequired?: boolean;
  url?: string; total?: number; userTransparency?: number | null; transparencySupported?: boolean;
};
const request = (action: string, fields: object = {}) =>
  invoke<Result>("manager_skin_request", { payload: { action, ...fields } });

function Preview({ theme, sample }: { theme: Theme; sample: boolean }) {
  const [local, setLocal] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!theme.key || !(theme.hasPreview || (theme.builtin && sample))) return;
    let current = true;
    void request("preview", { key: theme.key }).then(({ url }) => {
      if (current && url?.startsWith("data:image/")) setLocal(url);
    }).catch(() => {});
    return () => { current = false; };
  }, [theme.key, theme.builtin, theme.hasPreview, sample]);
  const url = local || (theme.previewUrl?.startsWith("https://") ? theme.previewUrl : "");
  return <div className="skin-cover">{url && !failed
    ? <img loading="lazy" decoding="async" referrerPolicy="no-referrer" src={url} alt="" onError={() => setFailed(true)} />
    : <Palette size={28} aria-hidden />}</div>;
}

async function readPackage(file: File) {
  if (!file.size || file.size > 32 * 1024 * 1024) throw new Error(t("主题包必须是 32 MiB 以内的普通 ZIP 文件"));
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { name: file.name, data };
}

export function DreamSkinPage({ onRescue }: { onRescue: () => void }) {
  const [view, setView] = useState<{ tab: Tab; page: number; result: Result }>();
  const [library, setLibrary] = useState<Result>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [communitySort, setCommunitySort] = useState<CommunitySort>("recent");
  const [localSort, setLocalSort] = useState<LocalSort>("default");
  const [draft, setDraft] = useState<number>();
  const [count, setCount] = useState(12);
  const sequence = useRef(0);
  const writing = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const tab = view?.tab ?? "overview";
  const page = view?.page ?? 0;
  const pages = view?.result.pages ?? 1;
  const labels = { overview: t("我的主题"), community: t("DreamSkin 社区"), market: t("主题市场") };

  function display(next: Tab, index: number, result: Result) {
    if (next === "overview") {
      setLibrary(result);
      setDraft(undefined);
    }
    setView({ tab: next, page: index, result });
    setCount(12);
    setQuery("");
  }

  async function load(next: Tab, index = 0, sort = communitySort) {
    if (writing.current) return;
    const id = ++sequence.current;
    setBusy(labels[next]);
    setNotice("");
    setError("");
    try {
      const result = await request(next, next === "community" ? { page: index, sort } : {});
      if (sequence.current !== id) return;
      if (result.status !== "ok") throw new Error(result.message || t("读取失败"));
      if (next === "community") setCommunitySort(sort);
      display(next, index, result);
    } catch (reason) {
      if (sequence.current === id) setError(String(reason));
    } finally {
      if (sequence.current === id) setBusy("");
    }
  }

  useEffect(() => {
    void load("overview");
    return () => { sequence.current++; };
  }, []);

  async function change(action: string, label: string, fields: object = {}, file?: File) {
    if (writing.current || busy) return;
    writing.current = true;
    const id = ++sequence.current;
    setNotice("");
    setError("");
    setBusy(label);
    try {
      const result = await request(action, file ? { media: await readPackage(file) } : fields);
      if (sequence.current !== id) return;
      if (!["ok", "pending_restart"].includes(result.status)) throw new Error(result.message || t("操作失败"));
      const restart = result.savedForNextLaunch || result.restartRequired || result.status === "pending_restart";
      setNotice([result.message, restart && t("重启 Codex 后完整生效。")].filter(Boolean).join(" "));
      const fresh = result.moduleInstalled !== undefined ? result : await request("overview");
      if (sequence.current !== id) return;
      if (fresh.status === "failed") throw new Error(fresh.message);
      if (action === "transparency") {
        setLibrary(fresh);
        setDraft(undefined);
        if (!restart && !result.message) setNotice(t("已应用皮肤透明度。"));
      } else {
        display("overview", 0, fresh);
      }
    } catch (reason) {
      if (sequence.current === id) setError(String(reason));
    } finally {
      writing.current = false;
      if (sequence.current === id) setBusy("");
    }
  }

  async function install(item: Theme) {
    if (item.applyCompatible === false || (item.installed && !item.updateAvailable)) return;
    if (item.updateAvailable && !await appConfirm(t("更新会覆盖主题库中的同名版本，继续吗？"), { title: item.name })) return;
    void change(tab === "market" ? "installMarket" : "installCommunity", item.name, { id: item.id });
  }

  const active = library?.enabled && !library.paused;
  const transparency = draft ?? library?.userTransparency;
  const saveTransparency = (value: number | null) => void change("transparency", t("皮肤透明度"), { value });
  const list = (view?.result.items ?? view?.result.themes ?? []).filter(item =>
    [item.name, item.author, item.authorDisplayName].some(s => s?.toLowerCase().includes(query.trim().toLowerCase())));
  if (tab !== "community" && localSort !== "default") {
    const key = (item: Theme) => localSort === "name" ? item.name : item.author || item.authorDisplayName || "";
    list.sort((a, b) => key(a).localeCompare(key(b)) || a.name.localeCompare(b.name));
  }

  return <section className="skin-library" aria-busy={Boolean(busy)}>
    <div className="skin-header">
      <div><small>{t("当前皮肤")}</small><h2>{active ? library?.activeName : t("默认外观")}</h2></div>
      <div className="skin-actions">
        {active && <button className="cx-secondary" disabled={!!busy} onClick={async () => {
          if (await appConfirm(t("确定恢复默认皮肤？会关闭当前皮肤并清掉当前窗口的皮肤样式，主题库不受影响。")))
            void change("restore", t("恢复默认皮肤"));
        }}>{t("恢复默认皮肤")}</button>}
        {library?.moduleInstalled && <>
          <input hidden ref={fileInput} type="file" accept=".zip" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void change("import", file.name, {}, file);
          }} />
          <button className="cx-secondary" disabled={!!busy} onClick={() => fileInput.current?.click()}><Upload size={14}/>{t("导入主题包")}</button>
        </>}
        <button className="cx-secondary" disabled={!!busy} onClick={() => void load(tab, page)}><RefreshCw size={14}/>{t("刷新")}</button>
      </div>
    </div>
    {library?.moduleInstalled && (library.transparencySupported ? <div className="skin-transparency">
      <label htmlFor="skin-transparency">{t("皮肤透明度")}</label>
      <input id="skin-transparency" type="range" min={0} max={100} step={1} disabled={!!busy}
        value={transparency ?? 30} onChange={event => setDraft(event.target.valueAsNumber)}
        aria-valuetext={transparency == null ? t("跟随主题") : `${transparency}%`} aria-describedby="skin-transparency-hint"/>
      <output htmlFor="skin-transparency">{transparency == null ? t("跟随主题") : `${transparency}%`}</output>
      <div className="skin-actions">
        <button className="cx-primary" disabled={!!busy || draft == null || draft === library.userTransparency}
          onClick={() => draft != null && saveTransparency(draft)}>{t("应用透明度")}</button>
        <button className="cx-secondary" disabled={!!busy || transparency == null}
          onClick={() => library.userTransparency == null ? setDraft(undefined) : saveTransparency(null)}>{t("跟随主题")}</button>
      </div>
      <small id="skin-transparency-hint">{t("数值越高，壁纸越清晰。此设置对支持透明度的主题生效。")}</small>
    </div> : active && <small>{t("当前皮肤引擎不支持调整透明度。")}</small>)}
    {library?.enhancementsEnabled === false && <div className="skin-note">{t("启用 Codex 增强后才能显示皮肤。")} <button className="cx-secondary" onClick={onRescue}>{t("启动急救")}</button></div>}
    {library?.moduleInstalled === false && <div className="skin-note">
      <p>{t("先安装皮肤拓展，再选择要应用的主题。安装不会改变当前外观。")}</p>
      <button disabled={!!busy} className="cx-primary" onClick={() => void change("installModule", t("安装皮肤拓展"), { confirmed: true })}>{t("安装皮肤拓展")}</button>
    </div>}
    {library?.moduleInstalled && <div className="skin-header">
      <div className="skin-tabs">{tabs.map(key => <button key={key} aria-pressed={tab === key} disabled={writing.current} onClick={() => void load(key)}>{labels[key]}</button>)}</div>
      <div className="skin-actions skin-filters">
        {tab === "community"
          ? <AppSelect<CommunitySort> ariaLabel={t("社区排序")} disabled={!!busy} value={communitySort}
            onChange={sort => void load("community", 0, sort)}
            options={[{value:"recent", label:t("最新发布")}, {value:"popular", label:t("下载量最高")}, {value:"favorites", label:t("收藏量最高")}]} />
          : <AppSelect<LocalSort> ariaLabel={t("主题排序")} value={localSort}
            onChange={sort => { setLocalSort(sort); setCount(12); }}
            options={[{value:"default", label:t("默认排序")}, {value:"name", label:t("按名称")}, {value:"author", label:t("按作者")}]} />}
        <input type="search" aria-label={t("筛选本页主题或作者")} placeholder={t("筛选本页主题或作者")} value={query} onChange={e => { setQuery(e.target.value); setCount(12); }} />
      </div>
    </div>}
    {busy && <div role="status" className="skin-note">{busy}…</div>}
    {error && <div role="alert" className="skin-note">{error}</div>}
    {notice && <div role="status" className="skin-note">{notice}</div>}
    {view?.result.warning && <div className="skin-note">{view.result.warning}</div>}
    {library?.moduleInstalled && <>
      {tab === "community" && <div className="skin-header">
        <small>{view?.result.total != null && tf("共 {0} 个主题", [view.result.total])}</small>
        <div className="skin-actions">
          <button className="cx-secondary" disabled={!!busy || page === 0} onClick={() => void load(tab, page - 1)}>{t("上一页")}</button>
          <span>{page + 1} / {pages}</span>
          <button className="cx-secondary" disabled={!!busy || page + 1 >= pages} onClick={() => void load(tab, page + 1)}>{t("下一页")}</button>
        </div>
      </div>}
      <div className="skin-grid">{list.slice(0, count).map(item => {
        const using = tab === "overview" && item.active && active;
        return <article key={`${tab}-${item.key ?? item.id}`} data-active={!!using}>
          <Preview theme={item} sample={!!library.sampleInstalled} />
          <div className="skin-info">
            <strong title={item.name}>{item.name}</strong>
            <small>{[item.author || item.authorDisplayName, item.version, item.builtin && t("内置"), using && t("使用中")].filter(Boolean).join(" · ")}</small>
            {tab === "community" && <small className="skin-stats">
              {item.downloadCount != null && <span><Download size={13} aria-hidden/>{tf("{0} 次下载", [item.downloadCount.toLocaleString()])}</span>}
              {item.favoriteCount != null && <span><Heart size={13} aria-hidden/>{tf("{0} 收藏", [item.favoriteCount.toLocaleString()])}</span>}
              {!!item.packageBytes && <span>{item.packageBytes >= 1048576
                ? `${(item.packageBytes / 1048576).toFixed(1)} MiB` : `${Math.ceil(item.packageBytes / 1024)} KiB`}</span>}
            </small>}
            <div className="skin-actions">{tab === "overview" ? <>
              {!using && <button className="cx-primary" disabled={!!busy || !library.enhancementsEnabled} onClick={() => void change("activate", item.name, { key: item.key })}>{t("应用")}</button>}
              {!item.builtin && item.id && <button disabled={!!busy} className="cx-secondary" onClick={async () => {
                const name = (await appPrompt(t("重命名主题"), { defaultValue: item.name }))?.trim();
                if (name && name !== item.name) void change("rename", name, { id: item.id, name });
              }}>{t("重命名")}</button>}
              {item.builtin && !library.sampleInstalled && <button className="cx-secondary" disabled={!!busy} onClick={() => void change("installSample", item.name, { confirmed: true })}>{t("下载示例壁纸")}</button>}
            </> : item.applyCompatible === false ? t("当前版本不兼容") : item.installed && !item.updateAvailable ? t("已安装")
              : <button className="cx-primary" disabled={!!busy} onClick={() => void install(item)}><Download size={14}/>{item.updateAvailable ? t("更新") : t("下载安装")}</button>}</div>
          </div>
        </article>;
      })}</div>
      {!busy && !list.length && <p>{t("本页没有匹配的主题。")}</p>}
      {list.length > count && <button className="cx-secondary" onClick={() => setCount(n => n + 12)}>{t("显示更多")} · {count} / {list.length}</button>}
    </>}
  </section>;
}
