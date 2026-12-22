import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gdsFixture, hierarchy, simple } from "./fixtures";
import { buildGdsExport, serializeGdsExport } from "../../frontend/src/lib/export/gdsExport";

async function main() {
  const directory = process.argv[2];
  if (!directory) throw new Error("Specify an output directory for the fixtures");
  await mkdir(directory, { recursive: true });
  for (const [name, annotations] of Object.entries({ simple, hierarchy })) {
    const { geometry, options } = gdsFixture(annotations);
    const { gds, lyp } = serializeGdsExport(buildGdsExport(geometry, options), true);
    await writeFile(path.join(directory, `${name}.gds`), gds);
    await writeFile(path.join(directory, `${name}.lyp`), lyp!);
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
