/** Builds route search objects with genuinely optional keys (exactOptionalPropertyTypes-safe). */
export function pickString<K extends string>(
  s: Record<string, unknown>,
  key: K,
  test?: (v: string) => boolean,
): { [P in K]?: string } {
  const v = s[key];
  return typeof v === "string" && (!test || test(v)) ? ({ [key]: v } as { [P in K]?: string }) : {};
}
