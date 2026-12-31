import type { OperatingRegionStrings } from "@netlistdraw/react";
import type { TFunction } from "../../i18n/useI18n";

const REGION_CODES = ["0", "1", "2", "3", "4", "?"] as const;
const CONTACT_NAMES = ["D", "G", "S", "B", "base", "C", "E"] as const;
const PARAM_NAMES = [
  "id", "ic", "ib", "von", "vdsat", "gm", "gds", "gpi", "gmu", "vbe", "vbc", "temperatureK",
] as const;

/**
 * Build the localized operating-region strings consumed by the shared
 * @netlistdraw/react card and legend. Every visible string comes from the MMO
 * EN/RU dictionaries; no transistor state is computed here.
 */
export function buildOperatingRegionStrings(t: TFunction): OperatingRegionStrings {
  const codes = {
    mos: {} as OperatingRegionStrings["codes"]["mos"],
    bjt: {} as OperatingRegionStrings["codes"]["bjt"],
  };
  for (const code of REGION_CODES) {
    for (const family of ["mos", "bjt"] as const) {
      codes[family][code] = {
        name: t(`operatingPoint:region.codes.${family}.${code}.name`),
        description: t(`operatingPoint:region.codes.${family}.${code}.description`),
      };
    }
  }
  const sourceLabels: Record<string, string> = {
    simulator: t("operatingPoint:region.sourceLabels.simulator"),
    "model-derived": t("operatingPoint:region.sourceLabels.modelDerived"),
    estimated: t("operatingPoint:region.sourceLabels.estimated"),
    unknown: t("operatingPoint:region.sourceLabels.unknown"),
  };
  const confidenceLabels: Record<string, string> = {
    high: t("operatingPoint:region.confidenceLabels.high"),
    medium: t("operatingPoint:region.confidenceLabels.medium"),
    low: t("operatingPoint:region.confidenceLabels.low"),
    none: t("operatingPoint:region.confidenceLabels.none"),
  };
  const channelLabels: Record<string, string> = {
    linear: t("operatingPoint:region.channelLabels.linear"),
    saturation: t("operatingPoint:region.channelLabels.saturation"),
    boundary: t("operatingPoint:region.channelLabels.boundary"),
  };
  const contactNames: Record<string, string> = {};
  for (const name of CONTACT_NAMES) contactNames[name] = t(`operatingPoint:region.contactNames.${name}`);
  const paramNames: Record<string, string> = {};
  for (const name of PARAM_NAMES) paramNames[name] = t(`operatingPoint:region.paramNames.${name}`);
  return {
    legendTitle: t("operatingPoint:region.legendTitle"),
    families: {
      mos: t("operatingPoint:region.familyMos"),
      bjt: t("operatingPoint:region.familyBjt"),
    },
    codes,
    classified: t("operatingPoint:region.classified"),
    unknownCount: t("operatingPoint:region.unknownCount"),
    cutoffCount: t("operatingPoint:region.cutoffCount"),
    cardTitle: t("operatingPoint:region.cardTitle"),
    key: t("operatingPoint:region.key"),
    path: t("operatingPoint:region.path"),
    type: t("operatingPoint:region.type"),
    model: t("operatingPoint:region.model"),
    code: t("operatingPoint:region.code"),
    meaning: t("operatingPoint:region.meaning"),
    source: t("operatingPoint:region.source"),
    confidence: t("operatingPoint:region.confidence"),
    contacts: t("operatingPoint:region.contacts"),
    differences: t("operatingPoint:region.differences"),
    parameters: t("operatingPoint:region.parameters"),
    currents: t("operatingPoint:region.currents"),
    criterion: t("operatingPoint:region.criterion"),
    margin: t("operatingPoint:region.margin"),
    channel: t("operatingPoint:region.channel"),
    missing: t("operatingPoint:region.missing"),
    warnings: t("operatingPoint:region.warnings"),
    noData: t("operatingPoint:region.noData"),
    noContacts: t("operatingPoint:region.noContacts"),
    unknownReason: t("operatingPoint:region.unknownReason"),
    sourceLabels,
    confidenceLabels,
    channelLabels,
    cutoffNote: t("operatingPoint:region.cutoffNote"),
    breakdownWarning: t("operatingPoint:region.breakdownWarning"),
    estimatedNote: t("operatingPoint:region.estimatedNote"),
    noDataNotice: t("operatingPoint:region.noDataNotice"),
    colorOnlyLabel: t("operatingPoint:region.colorOnlyLabel"),
    unitVolt: t("operatingPoint:region.unitVolt"),
    unitAmp: t("operatingPoint:region.unitAmp"),
    unitSiemens: t("operatingPoint:region.unitSiemens"),
    unitKelvin: t("operatingPoint:region.unitKelvin"),
    decimalSeparator: t("operatingPoint:region.decimalSeparator"),
    contactNames,
    paramNames,
  };
}
