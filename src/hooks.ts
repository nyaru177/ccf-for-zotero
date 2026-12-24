import { registerCASColumn } from "./modules/casColumn";
import {
  enqueueAutoClassifyItems,
  shutdownAutoSync,
  startAutoSync,
} from "./modules/autoSync";
import { registerCCFColumn } from "./modules/column";
import { shutdownBackgroundWarmup, startBackgroundWarmup } from "./modules/backgroundWarmup";
import { shutdownInitialization } from "./modules/initialization";
import { invalidateCASItemStates } from "./modules/casStorage";
import {
  registerRightClickMenu,
  registerToolsMenu,
  stopMenuRefresh,
  unregisterMenus,
} from "./modules/menu";
import { getAutoClassifyNewItems } from "./modules/pluginPrefs";
import { invalidateItemStates } from "./modules/storage";
import { softRefreshItemsView } from "./modules/viewRefresh";
import {
  attachInitializationPreferences,
  registerPreferencesPane,
  unregisterPreferencesPane,
} from "./modules/preferences";
import { createZToolkit } from "./utils/ztoolkit";

let notifierID: string | undefined;
let columnRegistration: Promise<PromiseSettledResult<string | false>[]> | undefined;

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);
  if (!addon.data.alive) return;

  await registerPreferencesPane();
  if (!addon.data.alive) {
    unregisterPreferencesPane();
    return;
  }
  columnRegistration = Promise.allSettled([registerCCFColumn(), registerCASColumn()]);
  for (const result of await columnRegistration) {
    if (result.status === "rejected") {
      ztoolkit.log("Could not register a CCF/CAS column", result.reason);
    }
  }
  if (!addon.data.alive) return;
  startAutoSync();
  notifierID ??= Zotero.Notifier.registerObserver(
    {
      notify(event, type, ids, extraData) {
        void onNotify(event, type, ids, extraData).catch((error) => {
          ztoolkit.log("Could not process Zotero item notification", error);
        });
      },
    },
    ["item"],
    "ccf-for-zotero",
  );

  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  addon.data.initialized = true;
  ztoolkit.log("CCF for Zotero initialized");
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow): Promise<void> {
  if (!addon.data.alive) return;
  addon.data.ztoolkit ??= createZToolkit();
  registerRightClickMenu(win);
  registerToolsMenu(win);
  startBackgroundWarmup(win);
}

async function onMainWindowUnload(win: Window): Promise<void> {
  unregisterMenus(win);
}

async function onShutdown(): Promise<void> {
  addon.data.alive = false;
  shutdownAutoSync();
  if (notifierID !== undefined) {
    try {
      Zotero.Notifier.unregisterObserver(notifierID);
    } catch (error) {
      ztoolkit.log("Could not unregister CCF/CAS item observer", error);
    } finally {
      notifierID = undefined;
    }
  }
  shutdownInitialization();
  shutdownBackgroundWarmup();
  for (const win of Zotero.getMainWindows()) {
    unregisterMenus(win);
  }
  unregisterPreferencesPane();
  await stopMenuRefresh();
  const registered = await columnRegistration;
  columnRegistration = undefined;
  const manager = Zotero.ItemTreeManager;
  for (const entry of registered || []) {
    if (entry.status !== "fulfilled" || !entry.value) continue;
    try {
      if (typeof manager?.unregisterColumns === "function") {
        await manager.unregisterColumns(entry.value);
      } else {
        manager?.unregisterColumn?.(entry.value);
      }
    } catch (error) {
      ztoolkit.log("Could not unregister a CCF/CAS column", error);
    }
  }
  ztoolkit.unregisterAll();
  // @ts-expect-error The add-on instance name is configured at build time.
  delete Zotero[addon.data.config.addonInstance];
}

async function onNotify(
  event: string,
  type: string,
  ids: Array<string | number>,
  _extraData: { [key: string]: any },
) {
  if (
    type !== "item" ||
    (event !== "add" && event !== "modify") ||
    ids.length === 0 ||
    Zotero.closing
  ) return;
  if (event === "modify") {
    invalidateItemStates(ids);
    invalidateCASItemStates(ids);
    if (!getAutoClassifyNewItems()) {
      softRefreshItemsView(ids);
    }
  }
  if (getAutoClassifyNewItems()) enqueueAutoClassifyItems(ids);
}

async function onPrefsEvent(
  type: string,
  data: { [key: string]: any },
): Promise<void> {
  if (type !== "load") return;
  const prefWindow = data?.window as Window | undefined;
  const root = prefWindow?.document?.getElementById("ccf-init-root");
  if (!prefWindow || !root) {
    ztoolkit.log("Could not find CCF/CAS preference pane root");
    return;
  }
  attachInitializationPreferences(prefWindow, root, addon.api);
}

export default {
  onStartup,
  onShutdown,
  onNotify,
  onMainWindowLoad,
  onMainWindowUnload,
  onPrefsEvent,
};
