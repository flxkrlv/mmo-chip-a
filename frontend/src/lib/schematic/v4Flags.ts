/**
 * v4Flags.ts — fresh-install preference defaults for v4 experiments.
 *
 * The public default for both flags stays `false`. A local `.env.local` can
 * enable them for fresh settings only; saved preferences are never overridden.
 */

function readEnv(
  name: string,
  env: Record<string, unknown> | undefined,
  viteValue: unknown,
): string {
  // An explicit env object is authoritative (useful for tests and callers);
  // otherwise use the statically inlined Vite value.
  const value = env !== undefined
    ? env[name]
    : viteValue;
  return (typeof value === "string" ? value : "").trim().toLowerCase();
}

export function envDefaultBooleanFlag(
  name: string,
  env?: Record<string, unknown>,
  viteValue?: unknown,
): boolean {
  const raw = readEnv(name, env, viteValue);
  return raw === "1" || raw === "true" || raw === "on" || raw === "yes";
}

export function envDefaultSeparateIndependentGroups(
  env?: Record<string, unknown>,
): boolean {
  // Literal `import.meta.env.VITE_*` access is required for Vite to inline
  // the value into production builds; dynamic indexing leaves it undefined.
  const viteValue = import.meta.env.VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS;
  return envDefaultBooleanFlag("VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS", env, viteValue);
}

export function envDefaultExperimentalV4(env?: Record<string, unknown>): boolean {
  const viteValue = import.meta.env.VITE_MMO_DEFAULT_EXPERIMENTAL_V4;
  return envDefaultBooleanFlag("VITE_MMO_DEFAULT_EXPERIMENTAL_V4", env, viteValue);
}
