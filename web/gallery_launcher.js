// ModelVault launcher: ComfyUI sidebar tab + floating buttons for canvas and
// app mode. Clean-room; opens the full Gallery overlay with no node required.
import { app } from "/scripts/app.js";

const SIDEBAR_ID = "illustrious-node-gallery";
const CANVAS_FAB_ID = "ng-fab-canvas";
const APP_FAB_ID = "ng-fab-appmode";
const STYLE_ID = "ng-launcher-style";

function openGallery() {
  window.__nodeGalleryApp?.open?.(null);
}

function sidebarButtonPresent() {
  return Boolean(document.querySelector(`[data-testid="${SIDEBAR_ID}-tab-button"]`));
}

function appModeActive() {
  if (app?.extensionManager?.appMode) return true;
  if (app?.appMode) return true;
  if (document.body?.classList.contains("app-mode")) return true;
  if (document.querySelector('[data-testid="app-mode"], .app-mode')) return true;
  // App Mode hardcodes sidebar to assets/apps; side-toolbar without our icon is app mode.
  return false;
}

function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .ng-fab { position:fixed; z-index:9000; width:46px; height:46px; border-radius:12px; border:1px solid #3a4452;
      background:#151b24; color:#cfe0ff; cursor:pointer; display:flex; align-items:center; justify-content:center;
      box-shadow:0 4px 14px #0008; font-size:20px; }
    .ng-fab:hover { background:#1f2935; border-color:#5a6b84; }
    #${CANVAS_FAB_ID} { right:14px; bottom:14px; }
    #${APP_FAB_ID} { right:14px; bottom:70px; }
    .ng-fab[hidden] { display:none !important; }
    .ng-sidebar-launcher { display:flex; flex-direction:column; gap:10px; padding:14px; color:#e4e8ee; font-size:13px; }
    .ng-sidebar-launcher h3 { margin:0; font-size:14px; }
    .ng-sidebar-launcher p { margin:0; opacity:.75; }
    .ng-sidebar-launcher button { padding:8px 10px; border-radius:7px; border:1px solid #3a4452; background:#1d222a; color:#cfe0ff; cursor:pointer; }
    .ng-sidebar-launcher button:hover { background:#243140; }
  `;
  document.head.appendChild(style);
}

function renderSidebarLauncher(element) {
  element.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "ng-sidebar-launcher";
  const title = document.createElement("h3");
  title.textContent = "ModelVault";
  const desc = document.createElement("p");
  desc.textContent = "Browse Civitai Checkpoints, UNet, LoRA, Photos; downloads, favorites, and saved prompts.";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "Open ModelVault";
  btn.addEventListener("click", openGallery);
  wrap.append(title, desc, btn);
  element.appendChild(wrap);
}

function bindSidebarLauncher() {
  const sidebar = app.extensionManager?.sidebarTab;
  if (typeof sidebar?.$subscribe !== "function") return;
  let previous = sidebar.activeSidebarTabId;
  sidebar.$subscribe(() => {
    const active = sidebar.activeSidebarTabId;
    if (active !== SIDEBAR_ID) { previous = active; return; }
    sidebar.activeSidebarTabId = previous;
    openGallery();
  }, { flush: "sync" });
}

const SETTING_HIDE_APP_FAB = "Illustrious.Gallery.hideAppModeFab";
const SETTING_HIDE_CANVAS_FAB = "Illustrious.Gallery.hideCanvasFab";

function settingOn(id) {
  try { return Boolean(app?.extensionManager?.setting?.get?.(id)); } catch { return false; }
}

function hasGalleryNodeOnCanvas() {
  return (app?.graph?._nodes || []).some((node) =>
    node?.type === "IllustriousLoraGallery" || node?.type === "IllustriousCombinedStacker" || node?.type === "IllustriousFullStacker");
}

function syncFabs() {
  injectStyle();
  const hasSidebar = sidebarButtonPresent();
  const inAppShell = Boolean(document.querySelector('[data-testid="side-toolbar"]'));
  const appMode = appModeActive();
  const canvasFab = document.getElementById(CANVAS_FAB_ID) || makeFab(CANVAS_FAB_ID, "ModelVault");
  const appFab = document.getElementById(APP_FAB_ID) || makeFab(APP_FAB_ID, "ModelVault");
  // App-mode floating button (fork parity): shown when our sidebar icon is
  // genuinely missing in an app shell (e.g. app mode hardcodes sidebar to
  // assets/apps). Works whether or not a Gallery node is already on canvas;
  // hidden by `hideAppModeFab`. Never shown alongside our sidebar icon.
  const appFabShown = (appMode || inAppShell) && !hasSidebar && !settingOn(SETTING_HIDE_APP_FAB);
  appFab.hidden = !appFabShown;
  // Canvas floating button: shown in canvas mode; hidden if disabled or when
  // the app-mode floating button is shown (never both at once).
  canvasFab.hidden = appFabShown || settingOn(SETTING_HIDE_CANVAS_FAB);
}

function makeFab(id, title) {
  const fab = document.createElement("button");
  fab.id = id;
  fab.type = "button";
  fab.className = "ng-fab";
  fab.title = title;
  fab.setAttribute("aria-label", title);
  fab.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><path d="M7.5 9.5h9M7.5 13.5h9M7.5 17.5h9" stroke-width="2.6"/></svg>';
  fab.addEventListener("click", openGallery);
  document.body.appendChild(fab);
  return fab;
}

function ensureLauncher() {
  injectStyle();
  const registerSidebarTab = app?.extensionManager?.registerSidebarTab;
  if (typeof registerSidebarTab === "function") {
    try {
      registerSidebarTab.call(app.extensionManager, {
        id: SIDEBAR_ID,
        icon: "pi pi-box",
        title: "ModelVault",
        tooltip: "ModelVault gallery: Civitai browser + model library",
        type: "custom",
        render: renderSidebarLauncher,
      });
      bindSidebarLauncher();
    } catch (error) {
      console.warn("[ModelVault] sidebar tab registration failed; floating button still available.", error);
    }
  }
  syncFabs();
  // Delayed first check + observe DOM churn for app-mode/sidebar changes (fork parity).
  window.setTimeout(syncFabs, 1200);
  window.setTimeout(syncFabs, 2500);
  if (typeof MutationObserver === "function") {
    let timer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(syncFabs, 300);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
}

app.registerExtension({
  name: "IllustriousLoaders.GalleryLauncher",
  async setup() {
    // ComfyUI setting: hide the app-mode floating button.
    try {
      app.ui?.settings?.addSetting?.({
        id: SETTING_HIDE_APP_FAB,
        name: "ModelVault: hide app-mode floating button",
        type: "boolean",
        defaultValue: false,
        onChange: () => syncFabs(),
      });
    } catch { /* settings API unavailable */ }
    try {
      app.ui?.settings?.addSetting?.({
        id: SETTING_HIDE_CANVAS_FAB,
        name: "ModelVault: hide canvas floating button",
        type: "boolean",
        defaultValue: false,
        onChange: () => syncFabs(),
      });
    } catch { /* settings API unavailable */ }
    ensureLauncher();
  },
});
