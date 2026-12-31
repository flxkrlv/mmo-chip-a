import { readFileSync } from "node:fs";

/** Reproduce the frozen v3 input on both old Windows and fresh LF checkouts.
 * The manifest still verifies the resulting bytes and SHA-256 exactly. */
export function readDemoBytes(file, id) {
  const bytes = readFileSync(file);
  if (id !== "lm2937-hierarchy" || bytes.includes(13)) return bytes;
  return Buffer.from(bytes.toString("utf8").replace(/\n/g, "\r\n"));
}
