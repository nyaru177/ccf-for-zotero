import { config } from "../../package.json";
import { getCASCatalogStatusText, getCASCatalogVersion } from "./casCatalog";
import { clearAutoCASStates, getCASCacheStatistics } from "./casStorage";
import { getCatalogVersion, getVenueCount } from "./matcher";
import { clearAutoItemStates, getCCFCacheStatistics } from "./storage";
import { softRefreshItemsView } from "./viewRefresh";

interface PluginSettings {
  autoClassifyNewItems: boolean;
  startupWarmupEnabled: boolean;
}

function getSetting(key: keyof PluginSettings): boolean {
  const value = Zotero.Prefs.get(`${config.prefsPrefix}.${key}`, true);
  return typeof value === "boolean" ? value : true;
}

function setSetting(key: keyof PluginSettings, enabled: boolean): void {
  Zotero.Prefs.set(`${config.prefsPrefix}.${key}`, enabled, true);
}

export function getAutoClassifyNewItems(): boolean {
  return getSetting("autoClassifyNewItems");
}

export function setAutoClassifyNewItems(enabled: boolean): void {
  setSetting("autoClassifyNewItems", enabled);
}

export function getStartupWarmupEnabled(): boolean {
  return getSetting("startupWarmupEnabled");
}

export function setStartupWarmupEnabled(enabled: boolean): void {
  setSetting("startupWarmupEnabled", enabled);
}

export function getPluginSettings(): PluginSettings {
  return {
    autoClassifyNewItems: getAutoClassifyNewItems(),
    startupWarmupEnabled: getStartupWarmupEnabled(),
  };
}

export function updatePluginSettings(patch: Partial<PluginSettings>): PluginSettings {
  if (patch.autoClassifyNewItems !== undefined) {
    setAutoClassifyNewItems(patch.autoClassifyNewItems);
  }
  if (patch.startupWarmupEnabled !== undefined) {
    setStartupWarmupEnabled(patch.startupWarmupEnabled);
  }
  return getPluginSettings();
}

export function getCacheStatistics() {
  return { ccf: getCCFCacheStatistics(), cas: getCASCacheStatistics() };
}

export function clearAutoCaches(): { ccfCleared: number; casCleared: number } {
  const ccfCleared = clearAutoItemStates();
  const casCleared = clearAutoCASStates();
  softRefreshItemsView();
  return { ccfCleared, casCleared };
}

export function getCatalogInfo() {
  return {
    ccf: { version: getCatalogVersion(), venueCount: getVenueCount() },
    cas: { version: getCASCatalogVersion(), statusText: getCASCatalogStatusText() },
  };
}
