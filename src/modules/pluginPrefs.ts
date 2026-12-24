import { config } from "../../package.json";
import { getCASCatalogStatusText, getCASCatalogVersion } from "./casCatalog";
import { clearAutoCASStates, getCASCacheStatistics } from "./casStorage";
import { getCatalogVersion, getVenueCount } from "./matcher";
import { clearAutoItemStates, getCCFCacheStatistics } from "./storage";
import { subscribeCacheChanges } from "./cacheEvents";
import {
  CustomTrackPolicies,
  CustomTrackPolicy,
  NonMainDisplayMode,
  NonMainDisplaySettings,
} from "./types";
import { softRefreshItemsView } from "./viewRefresh";

export const DEFAULT_NON_MAIN_DISPLAY_SETTINGS: NonMainDisplaySettings = {
  nonMainDisplayMode: "enhanced",
  customTrackPolicies: {
    findings: "downgrade-1",
    workshop: "downgrade-1",
    short: "downgrade-1",
    demo: "tag-only",
  },
  distinguishNonMainInList: true,
  showParentVenueInTooltip: true,
  includeNonMainInSort: true,
};

export interface PluginSettings extends NonMainDisplaySettings {
  autoClassifyNewItems: boolean;
  startupWarmupEnabled: boolean;
}

const VALID_MODES = new Set<NonMainDisplayMode>(["strict", "enhanced", "custom"]);
const VALID_POLICIES = new Set<CustomTrackPolicy>([
  "downgrade-1",
  "tag-only",
  "strict-none",
]);

function readPref(key: string): unknown {
  try {
    return Zotero?.Prefs?.get?.(`${config.prefsPrefix}.${key}`, true);
  } catch {
    return undefined;
  }
}

function writePref(key: string, value: boolean | string): void {
  Zotero.Prefs.set(`${config.prefsPrefix}.${key}`, value, true);
}

function getBooleanSetting(key: string, fallback = true): boolean {
  const value = readPref(key);
  return typeof value === "boolean" ? value : fallback;
}

export function getAutoClassifyNewItems(): boolean {
  return getBooleanSetting("autoClassifyNewItems", true);
}

export function setAutoClassifyNewItems(enabled: boolean): void {
  writePref("autoClassifyNewItems", enabled);
}

export function getStartupWarmupEnabled(): boolean {
  return getBooleanSetting("startupWarmupEnabled", true);
}

export function setStartupWarmupEnabled(enabled: boolean): void {
  writePref("startupWarmupEnabled", enabled);
}

export function getNonMainDisplayMode(): NonMainDisplayMode {
  const value = readPref("nonMainDisplayMode");
  if (typeof value === "string" && VALID_MODES.has(value as NonMainDisplayMode)) {
    return value as NonMainDisplayMode;
  }
  return DEFAULT_NON_MAIN_DISPLAY_SETTINGS.nonMainDisplayMode;
}

export function getCustomTrackPolicies(): CustomTrackPolicies {
  const defaults = DEFAULT_NON_MAIN_DISPLAY_SETTINGS.customTrackPolicies;
  const raw = readPref("customTrackPolicies");
  if (typeof raw !== "string" || !raw) return { ...defaults };
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof CustomTrackPolicies, unknown>>;
    const pick = (key: keyof CustomTrackPolicies): CustomTrackPolicy => {
      const candidate = parsed?.[key];
      return typeof candidate === "string" && VALID_POLICIES.has(candidate as CustomTrackPolicy)
        ? (candidate as CustomTrackPolicy)
        : defaults[key];
    };
    return {
      findings: pick("findings"),
      workshop: pick("workshop"),
      short: pick("short"),
      demo: pick("demo"),
    };
  } catch {
    return { ...defaults };
  }
}

export function getNonMainDisplaySettings(): NonMainDisplaySettings {
  return {
    nonMainDisplayMode: getNonMainDisplayMode(),
    customTrackPolicies: getCustomTrackPolicies(),
    distinguishNonMainInList: getBooleanSetting(
      "distinguishNonMainInList",
      DEFAULT_NON_MAIN_DISPLAY_SETTINGS.distinguishNonMainInList,
    ),
    showParentVenueInTooltip: getBooleanSetting(
      "showParentVenueInTooltip",
      DEFAULT_NON_MAIN_DISPLAY_SETTINGS.showParentVenueInTooltip,
    ),
    includeNonMainInSort: getBooleanSetting(
      "includeNonMainInSort",
      DEFAULT_NON_MAIN_DISPLAY_SETTINGS.includeNonMainInSort,
    ),
  };
}

export function getPluginSettings(): PluginSettings {
  return {
    autoClassifyNewItems: getAutoClassifyNewItems(),
    startupWarmupEnabled: getStartupWarmupEnabled(),
    ...getNonMainDisplaySettings(),
  };
}

export function updatePluginSettings(
  patch: Partial<PluginSettings> & {
    customTrackPolicies?: Partial<CustomTrackPolicies>;
  },
): PluginSettings {
  if (patch.autoClassifyNewItems !== undefined) {
    setAutoClassifyNewItems(patch.autoClassifyNewItems);
  }
  if (patch.startupWarmupEnabled !== undefined) {
    setStartupWarmupEnabled(patch.startupWarmupEnabled);
  }

  let displayChanged = false;
  if (patch.nonMainDisplayMode !== undefined && VALID_MODES.has(patch.nonMainDisplayMode)) {
    writePref("nonMainDisplayMode", patch.nonMainDisplayMode);
    displayChanged = true;
  }
  if (patch.customTrackPolicies !== undefined) {
    const current = getCustomTrackPolicies();
    const next: CustomTrackPolicies = { ...current };
    for (const key of ["findings", "workshop", "short", "demo"] as const) {
      const value = patch.customTrackPolicies[key];
      if (value !== undefined && VALID_POLICIES.has(value)) {
        next[key] = value;
      }
    }
    writePref("customTrackPolicies", JSON.stringify(next));
    displayChanged = true;
  }
  if (patch.distinguishNonMainInList !== undefined) {
    writePref("distinguishNonMainInList", Boolean(patch.distinguishNonMainInList));
    displayChanged = true;
  }
  if (patch.showParentVenueInTooltip !== undefined) {
    writePref("showParentVenueInTooltip", Boolean(patch.showParentVenueInTooltip));
    displayChanged = true;
  }
  if (patch.includeNonMainInSort !== undefined) {
    writePref("includeNonMainInSort", Boolean(patch.includeNonMainInSort));
    displayChanged = true;
  }

  if (displayChanged) {
    softRefreshItemsView();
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

export { subscribeCacheChanges };
