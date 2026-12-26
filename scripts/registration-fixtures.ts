/**
 * registration-fixtures.ts — Gate 6 fixture generator / Gate 7 GUI input.
 *
 * Writes deterministic synthetic IC fixtures (PNG images, landmarks JSON/CSV
 * compatible with the workbench import, and a manifest with checksums) into
 * an output directory. The default directory is ignored by git.
 *
 * Usage:
 *   npx tsx scripts/registration-fixtures.ts
 *   npx tsx scripts/registration-fixtures.ts --out <dir> [--scenario affine|homography|nonlinear|all] [--json]
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  createSyntheticFixture,
  SYNTHETIC_SCENARIOS,
  type SyntheticFixture,
  type SyntheticFixtureScenario
} from "shared/registrationFixtures";
import type { RgbaBuffer } from "shared/registration";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT = path.join(REPO_ROOT, "dist", "registration-fixtures");

interface CliOptions {
  outDir: string;
  scenarios: SyntheticFixtureScenario[];
  json: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let outDir = DEFAULT_OUT;
  let scenarioArg = "all";
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") {
      const value = argv[++i];
      if (!value) throw new Error("--out requires a directory");
      outDir = path.resolve(value);
    } else if (arg.startsWith("--out=")) {
      outDir = path.resolve(arg.slice("--out=".length));
    } else if (arg === "--scenario") {
      scenarioArg = argv[++i] ?? "";
    } else if (arg.startsWith("--scenario=")) {
      scenarioArg = arg.slice("--scenario=".length);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: registration-fixtures.ts [--out <dir>] [--scenario affine|homography|nonlinear|all] [--json]"
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  let scenarios: SyntheticFixtureScenario[];
  if (scenarioArg === "all") {
    scenarios = [...SYNTHETIC_SCENARIOS];
  } else if ((SYNTHETIC_SCENARIOS as string[]).includes(scenarioArg)) {
    scenarios = [scenarioArg as SyntheticFixtureScenario];
  } else {
    throw new Error(
      `unknown scenario "${scenarioArg}" (expected ${SYNTHETIC_SCENARIOS.join("|")}|all)`
    );
  }
  return { outDir, scenarios, json };
}

function sha256(buffer: Uint8Array): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function formatCoordinate(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

function landmarksJson(fixture: SyntheticFixture): string {
  return (
    JSON.stringify(
      {
        format: "mmo-chip-control-points",
        version: 1,
        coordinateSpace: "native-source-pixels",
        scenario: fixture.scenario,
        width: fixture.width,
        height: fixture.height,
        description: fixture.truth.description,
        points: fixture.points.map((point) => ({
          id: point.id,
          role: point.role,
          ref: { x: point.ref.x, y: point.ref.y },
          move: { x: point.move.x, y: point.move.y }
        }))
      },
      null,
      2
    ) + "\n"
  );
}

function landmarksCsv(fixture: SyntheticFixture): string {
  const lines = ["id,role,ref_x,ref_y,move_x,move_y"];
  for (const point of fixture.points) {
    lines.push(
      [
        point.id,
        point.role,
        formatCoordinate(point.ref.x),
        formatCoordinate(point.ref.y),
        formatCoordinate(point.move.x),
        formatCoordinate(point.move.y)
      ].join(",")
    );
  }
  return lines.join("\n") + "\n";
}

async function writePng(file: string, image: RgbaBuffer): Promise<void> {
  await sharp(Buffer.from(image.data), {
    raw: { width: image.width, height: image.height, channels: 4 }
  })
    .png({ compressionLevel: 9 })
    .toFile(file);
}

interface ManifestFixture {
  scenario: SyntheticFixtureScenario;
  description: string;
  width: number;
  height: number;
  files: {
    referencePng: string;
    movingPng: string;
    landmarksJson: string;
    landmarksCsv: string;
  };
  checksums: {
    referenceRgbaSha256: string;
    movingRgbaSha256: string;
  };
  pointCounts: { total: number; fit: number; check: number };
  landmarks: Array<{
    id: string;
    role: string;
    ref: { x: number; y: number };
    move: { x: number; y: number };
  }>;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  await fs.mkdir(options.outDir, { recursive: true });

  const manifestFixtures: ManifestFixture[] = [];
  for (const scenario of options.scenarios) {
    const fixture = createSyntheticFixture(scenario);
    const prefix = `${scenario}`;
    const referencePng = `${prefix}-reference.png`;
    const movingPng = `${prefix}-moving.png`;
    const jsonName = `${prefix}-landmarks.json`;
    const csvName = `${prefix}-landmarks.csv`;

    await writePng(path.join(options.outDir, referencePng), fixture.reference);
    await writePng(path.join(options.outDir, movingPng), fixture.moving);
    await fs.writeFile(path.join(options.outDir, jsonName), landmarksJson(fixture), "utf8");
    await fs.writeFile(path.join(options.outDir, csvName), landmarksCsv(fixture), "utf8");

    manifestFixtures.push({
      scenario,
      description: fixture.truth.description,
      width: fixture.width,
      height: fixture.height,
      files: {
        referencePng,
        movingPng,
        landmarksJson: jsonName,
        landmarksCsv: csvName
      },
      checksums: {
        referenceRgbaSha256: sha256(fixture.reference.data),
        movingRgbaSha256: sha256(fixture.moving.data)
      },
      pointCounts: {
        total: fixture.points.length,
        fit: fixture.fitPoints.length,
        check: fixture.checkPoints.length
      },
      landmarks: fixture.points.map((point) => ({
        id: point.id,
        role: point.role,
        ref: point.ref,
        move: point.move
      }))
    });
  }

  const manifest = {
    generator: "scripts/registration-fixtures.ts",
    coordinateSpace: "native-source-pixels",
    pixelCentreConvention: "(i + 0.5, j + 0.5)",
    node: process.version,
    fixtures: manifestFixtures
  };
  await fs.writeFile(
    path.join(options.outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );

  if (options.json) {
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }
  console.log(`Wrote ${manifestFixtures.length} fixture(s) to ${options.outDir}`);
  for (const fixture of manifestFixtures) {
    console.log(
      `  ${fixture.scenario}: ${fixture.width}x${fixture.height}, ` +
        `${fixture.pointCounts.fit} fit + ${fixture.pointCounts.check} check ` +
        `(${fixture.files.referencePng}, ${fixture.files.movingPng}, ${fixture.files.landmarksCsv})`
    );
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
