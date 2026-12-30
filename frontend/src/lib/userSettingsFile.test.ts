import { beforeEach, describe, expect, it } from "vitest";
import { usePreferences } from "../state/preferences";
import {
  SETTINGS_REGISTRY,
  GLOBAL_SETTING_KEYS,
  PROJECT_SETTING_KEYS,
  USER_PROJECT_SETTING_KEYS,
  USER_SETTING_KEYS,
  SESSION_SETTING_KEYS,
  SECRET_SETTING_PATHS,
  MACHINE_PATH_SETTING_KEYS,
  getSettingMeta,
  getSettingDefault,
  exportableGroups,
  isExportableKey,
  validateSettingValue
} from "./settingsTiers";
import {
  collectUserSettings,
  parseSettingsFile,
  applyParsedSettings,
  resetSettingsGroup,
  resetAllUserSettings,
  stripSecretPaths,
  SETTINGS_FILE_KIND,
  SETTINGS_FILE_VERSION
} from "./userSettingsFile";
import {
  collectTierState,
  applyTierState,
  collectUserProjectSlice,
  applyUserProjectSlice
} from "./settingsStore";

const initial = usePreferences.getInitialState();

function restorePrefs() {
  usePreferences.setState(initial as never, true);
}

beforeEach(restorePrefs);

describe("settings registry", () => {
  it("partitions every persisted preference data key into exactly one tier", () => {
    const dataKeys = Object.keys(initial).filter(
      (key) => typeof (initial as unknown as Record<string, unknown>)[key] !== "function"
    );
    const registryKeys = SETTINGS_REGISTRY.filter((m) => m.persisted).map((m) => m.key);
    expect(new Set(registryKeys).size).toBe(registryKeys.length);
    for (const key of dataKeys) {
      const meta = getSettingMeta(key);
      expect(meta, key).toBeDefined();
      expect(meta!.persisted, key).toBe(true);
    }
    // Every registry tier bucket is complete relative to shared/settings.
    const keysOf = (tier: string) =>
      SETTINGS_REGISTRY.filter((m) => m.persisted && m.tier === tier).map((m) => m.key).sort();
    expect(keysOf("global")).toEqual([...GLOBAL_SETTING_KEYS].sort());
    expect(keysOf("project")).toEqual([...PROJECT_SETTING_KEYS].sort());
    expect(keysOf("userProject")).toEqual([...USER_PROJECT_SETTING_KEYS].sort());
    expect(keysOf("user")).toEqual([...USER_SETTING_KEYS].sort());
    expect(dataKeys.length).toBe(
      GLOBAL_SETTING_KEYS.length +
        PROJECT_SETTING_KEYS.length +
        USER_PROJECT_SETTING_KEYS.length +
        USER_SETTING_KEYS.length
    );
    expect([...SESSION_SETTING_KEYS].every((k) => getSettingMeta(k)?.tier === "session")).toBe(
      true
    );
  });

  it("exports only user and userProject keys, never global/project/secrets/machine path", () => {
    const exported = SETTINGS_REGISTRY.filter((m) => m.exported);
    expect(exported.length).toBeGreaterThan(0);
    for (const meta of exported) {
      expect(["user", "userProject"]).toContain(meta.tier);
      expect(meta.secret).toBe(false);
      expect(meta.machinePath).toBe(false);
      expect(isExportableKey(meta.key)).toBe(true);
    }
    for (const key of [...GLOBAL_SETTING_KEYS, ...PROJECT_SETTING_KEYS]) {
      expect(isExportableKey(key), key).toBe(false);
    }
    for (const key of [...SECRET_SETTING_PATHS, ...MACHINE_PATH_SETTING_KEYS]) {
      const top = key.split(".")[0];
      expect(isExportableKey(top), key).toBe(false);
    }
    expect(exportableGroups()).not.toContain("project");
    expect(exportableGroups()).not.toContain("session");
  });

  it("validates enums, colours, numeric ranges, kinds and nullable numbers", () => {
    expect(validateSettingValue("siteTheme", "light").ok).toBe(true);
    expect(validateSettingValue("siteTheme", "midnight").ok).toBe(false);
    expect(validateSettingValue("netColor", "#a1b2c3").ok).toBe(true);
    expect(validateSettingValue("netColor", "red").ok).toBe(false);
    expect(validateSettingValue("netColors", { "net:1": "#ffffff" }).ok).toBe(true);
    expect(validateSettingValue("netColors", { "net:1": "nope" }).ok).toBe(false);
    expect(validateSettingValue("netLabelStepPx", 100).ok).toBe(true);
    expect(validateSettingValue("netLabelStepPx", 10).ok).toBe(false);
    expect(validateSettingValue("assistantMaxHypotheses", 21).ok).toBe(false);
    expect(validateSettingValue("vectorOverlayHidden", "yes").ok).toBe(false);
    expect(validateSettingValue("hiddenKinds", ["via", "text"]).ok).toBe(true);
    expect(validateSettingValue("hiddenKinds", "via").ok).toBe(false);
    expect(validateSettingValue("vectorParams", { channel: "gray" }).ok).toBe(true);
    expect(validateSettingValue("vectorParams", null).ok).toBe(false);
    expect(validateSettingValue("netlistNodeNode", null).ok).toBe(true);
    expect(validateSettingValue("netlistNodeNode", 42).ok).toBe(true);
    expect(validateSettingValue("netlistNodeNode", "42").ok).toBe(false);
    // Operating-point layout preferences.
    expect(validateSettingValue("useOperatingPoint", false).ok).toBe(true);
    expect(validateSettingValue("useOperatingPoint", "false").ok).toBe(false);
    expect(validateSettingValue("showNodeVoltages", true).ok).toBe(true);
    expect(validateSettingValue("voltageInfluence", "balanced").ok).toBe(true);
    expect(validateSettingValue("voltageInfluence", "extreme").ok).toBe(false);
    expect(validateSettingValue("rowLimitMode", "strict").ok).toBe(true);
    expect(validateSettingValue("rowLimitMode", "loose").ok).toBe(false);
    expect(validateSettingValue("maxDeviceRows", null).ok).toBe(true);
    expect(validateSettingValue("maxDeviceRows", 4).ok).toBe(true);
    expect(validateSettingValue("maxDeviceRows", 0).ok).toBe(false);
    expect(validateSettingValue("maxDeviceRows", 2.5).ok).toBe(false);
    expect(validateSettingValue("maxDeviceRows", "4").ok).toBe(false);
    expect(validateSettingValue("layoutShape", "analog").ok).toBe(true);
    expect(validateSettingValue("layoutShape", "legacy").ok).toBe(true);
    expect(validateSettingValue("layoutShape", "unknown").ok).toBe(false);
    expect(validateSettingValue("lastCustomMaxDeviceRows", null).ok).toBe(true);
    expect(validateSettingValue("lastCustomMaxDeviceRows", 7).ok).toBe(true);
    expect(validateSettingValue("lastCustomMaxDeviceRows", 0).ok).toBe(false);
    expect(validateSettingValue("notAKey", 1).ok).toBe(false);
  });
});

describe("user settings file", () => {
  it("collects personal settings only and strips secrets", () => {
    usePreferences.setState({
      siteTheme: "light",
      llmProvider: { provider: "openai", model: "gpt-4o", apiKey: "sk-secret" },
      snapGridUm: 7,
      netColor: "#112233",
      savedViewports: { dieA: { cx: 1, cy: 2, zoom: 1 } as never },
      netWidthByDie: { dieA: 14 }
    } as never);

    const file = collectUserSettings();
    expect(file.kind).toBe(SETTINGS_FILE_KIND);
    expect(file.version).toBe(SETTINGS_FILE_VERSION);
    expect(file.settings.siteTheme).toBe("light");
    expect(file.settings.netWidthByDie).toEqual({ dieA: 14 });
    expect(file.settings.savedViewports).toEqual({ dieA: { cx: 1, cy: 2, zoom: 1 } });
    for (const key of [...GLOBAL_SETTING_KEYS, ...PROJECT_SETTING_KEYS]) {
      expect(key in file.settings, key).toBe(false);
    }
    expect("llmProvider" in file.settings).toBe(false);
    expect(JSON.stringify(file)).not.toContain("sk-secret");
    expect(file.groups).not.toContain("project");

    const onlyAppearance = collectUserSettings({ groups: ["appearance"] });
    expect(onlyAppearance.settings.siteTheme).toBe("light");
    expect("netWidthByDie" in onlyAppearance.settings).toBe(false);
    expect(onlyAppearance.groups).toEqual(["appearance"]);
  });

  it("previews valid, invalid, unknown, excluded-tier, secret, machinePath and session keys", () => {
    const text = JSON.stringify({
      kind: SETTINGS_FILE_KIND,
      version: SETTINGS_FILE_VERSION,
      exportedAt: "2026-01-01T00:00:00.000Z",
      groups: ["appearance", "editor"],
      settings: {
        siteTheme: "light",
        netLabelStepPx: 9999,
        someFutureKey: "x",
        snapGridUm: 5,
        llmProvider: { provider: "openai", apiKey: "sk-leak" },
        ngspicePath: "/usr/bin/ngspice",
        "session.dieId": "dieX"
      }
    });
    const parsed = parseSettingsFile("settings.json", text);
    expect(parsed.migratedFrom).toBeUndefined();
    const byKey = Object.fromEntries(parsed.entries.map((e) => [e.key, e]));
    expect(byKey.siteTheme.status).toBe("valid");
    expect(byKey.siteTheme.group).toBe("appearance");
    expect(byKey.netLabelStepPx.status).toBe("invalid");
    expect(byKey.someFutureKey.status).toBe("unknown");
    expect(byKey.snapGridUm.status).toBe("excluded-tier");
    expect(byKey.llmProvider.status).toBe("secret");
    expect(byKey.llmProvider.value).toBeUndefined();
    expect(byKey.ngspicePath.status).toBe("machinePath");
    expect(byKey["session.dieId"].status).toBe("session");
    expect(parsed.settings).toEqual({ siteTheme: "light" });
  });

  it("accepts legacy, zustand and raw shapes and rejects future/malformed files", () => {
    const legacy = parseSettingsFile(
      "legacy.json",
      JSON.stringify({ kind: "mca-user-settings", version: 1, settings: { siteTheme: "light" } })
    );
    expect(legacy.kind).toBe("mca-user-settings");
    expect(legacy.migratedFrom).toBe("mca-user-settings-v1");
    expect(legacy.settings).toEqual({ siteTheme: "light" });

    const zustand = parseSettingsFile(
      "prefs.json",
      JSON.stringify({ state: { siteTheme: "dark", netColor: "#123456" }, version: 2 })
    );
    expect(zustand.kind).toBe("raw");
    expect(zustand.migratedFrom).toBe("preferences-v2");
    expect(zustand.settings).toEqual({ siteTheme: "dark" });
    expect(zustand.entries.find((e) => e.key === "netColor")?.status).toBe("excluded-tier");

    const raw = parseSettingsFile("raw.json", JSON.stringify({ measures: 3 }));
    expect(raw.settings).toEqual({});
    expect(raw.migratedFrom).toBe("raw-preferences");

    expect(() =>
      parseSettingsFile(
        "future.json",
        JSON.stringify({ kind: SETTINGS_FILE_KIND, version: 99, settings: {} })
      )
    ).toThrow(/unsupported settings version/);
    expect(() => parseSettingsFile("bad.json", "{not json")).toThrow(/not valid JSON/);
    expect(() => parseSettingsFile("array.json", "[]")).toThrow(/must contain an object/);
  });

  it("applies partial imports by key and skips invalid entries", () => {
    const parsed = parseSettingsFile(
      "settings.json",
      JSON.stringify({
        kind: SETTINGS_FILE_KIND,
        version: SETTINGS_FILE_VERSION,
        settings: {
          siteTheme: "light",
          netLabelStepPx: 120,
          netWidthByDie: { dieA: 15 },
          netLabelStepPxBad: 10
        }
      })
    );
    const result = applyParsedSettings(parsed, { keys: ["siteTheme", "netLabelStepPx"] });
    expect(result.applied.sort()).toEqual(["netLabelStepPx", "siteTheme"]);
    expect(usePreferences.getState().siteTheme).toBe("light");
    expect(usePreferences.getState().netLabelStepPx).toBe(120);
    expect(usePreferences.getState().netWidthByDie).toEqual(initial.netWidthByDie);

    const byGroup = applyParsedSettings(parsed, { groups: ["editor"] });
    expect(byGroup.applied).toEqual(["netWidthByDie"]);
    expect(usePreferences.getState().netWidthByDie).toEqual({ dieA: 15 });
  });

  it("resets a UI group or all personal settings to defaults without touching shared keys", () => {
    usePreferences.setState({
      siteTheme: "light",
      netLabelStepPx: 200,
      snapGridUm: 9,
      llmProvider: { provider: "openai", model: "x", apiKey: "sk-keep" }
    } as never);

    const resetAppearance = resetSettingsGroup("appearance");
    expect(resetAppearance).toContain("siteTheme");
    expect(usePreferences.getState().siteTheme).toBe(getSettingDefault("siteTheme"));
    expect(usePreferences.getState().netLabelStepPx).toBe(getSettingDefault("netLabelStepPx"));

    usePreferences.setState({ netLabelStepPx: 200 } as never);
    resetAllUserSettings();
    expect(usePreferences.getState().netLabelStepPx).toBe(getSettingDefault("netLabelStepPx"));
    expect(usePreferences.getState().snapGridUm).toBe(9);
    expect(usePreferences.getState().llmProvider).toEqual({
      provider: "openai",
      model: "x",
      apiKey: "sk-keep"
    });
  });

  it("stripSecretPaths removes only the named leaf from a clone", () => {
    const input = { provider: "openai", apiKey: "sk-x", nested: { apiKey: "sk-y" } };
    const out = stripSecretPaths("llmProvider", input, ["llmProvider.apiKey"]);
    expect(out.stripped).toBe(true);
    expect(out.value).toEqual({ provider: "openai", nested: { apiKey: "sk-y" } });
    expect(input.apiKey).toBe("sk-x");
    expect(stripSecretPaths("siteTheme", "dark").stripped).toBe(false);
  });
});

describe("settings tier sync helpers", () => {
  it("collects/apply global tier while preserving local secrets and rejecting unknown keys", () => {
    usePreferences.setState(
      {
        llmProvider: { provider: "openai", model: "local-model", apiKey: "sk-local" },
        ngspiceMode: "server",
        ngspicePath: "/opt/ngspice"
      } as never
    );
    const collected = collectTierState("global");
    expect(collected.ngspiceMode).toBe("server");
    expect(collected.ngspicePath).toBe("/opt/ngspice");
    expect("apiKey" in (collected.llmProvider as Record<string, unknown>)).toBe(false);

    const applied = applyTierState("global", {
      ngspiceMode: "wasm",
      llmProvider: { provider: "openrouter", model: "remote-model" },
      siteTheme: "light",
      sheetR: "not an object"
    });
    expect(applied.sort()).toEqual(["llmProvider", "ngspiceMode"]);
    expect(usePreferences.getState().ngspiceMode).toBe("wasm");
    expect(usePreferences.getState().llmProvider).toEqual({
      provider: "openrouter",
      model: "remote-model",
      apiKey: "sk-local"
    });
    expect(usePreferences.getState().siteTheme).toBe(initial.siteTheme);
  });

  it("collects/apply userProject slice for one die, keeping other dies and pruning absent keys", () => {
    usePreferences.setState(
      {
        netWidthByDie: { dieA: 12, dieB: 20 },
        savedViewports: { dieA: { cx: 1, cy: 2, zoom: 2 } as never, dieB: { cx: 9, cy: 9, zoom: 1 } as never }
      } as never
    );
    const slice = collectUserProjectSlice("dieA");
    expect(slice.netWidthByDie).toBe(12);
    expect(slice.savedViewports).toEqual({ cx: 1, cy: 2, zoom: 2 });

    const applied = applyUserProjectSlice("dieA", { netWidthByDie: 16 });
    expect(applied).toContain("netWidthByDie");
    expect(applied).toContain("savedViewports");
    expect(usePreferences.getState().netWidthByDie).toEqual({ dieA: 16, dieB: 20 });
    expect(usePreferences.getState().savedViewports).toEqual({
      dieB: { cx: 9, cy: 9, zoom: 1 }
    });
  });
});
