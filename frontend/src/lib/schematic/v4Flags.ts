/**
 * v4Flags.ts — fresh-install preference defaults for v4 experiments.
 *
 * The public default for both flags stays `false`. A local `.env.local` can
 * enable them for fresh settings only; saved preferences are never overridden.
 */

function readEnv(name: string, env?: Record<string, unknown>): string {
  const viteRaw = typeof env?.[name] === "string" ? (env[name] as string) : undefined;
  // Vitest exposes stubbed variables through process.env only, so fall back to
  // it when the Vite env object has no explicit value.
  const nodeRaw =
    viteRaw === undefined &&
    typeof process !== "undefined" &&
    process.env &&
    typeof process.env[name] === "string"
      ? process.env[name]
      : undefined;
  return (viteRaw ?? nodeRaw ?? "").trim().toLowerCase();
}

export function envDefaultBooleanFlag(
  name: string,
  env: Record<string, unknown> | undefined = (import.meta as { env?: Record<string, unknown> }).env,
): boolean {
  const raw = readEnv(name, env);
  return raw === "1" || raw === "true" || raw === "on" || raw === "yes";
}

export function envDefaultSeparateIndependentGroups(
  env?: Record<string, unknown>,
): boolean {
  return envDefaultBooleanFlag("VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS", env);
}

export function envDefaultExperimentalV4(env?: Record<string, unknown>): boolean {
  return envDefaultBooleanFlag("VITE_MMO_DEFAULT_EXPERIMENTAL_V4", env);
}
