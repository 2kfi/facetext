export function splitStatements(sql: string): string[] {
  const stripped = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  return stripped
    .split(/;\s*(?:\n|$)/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function toPgPlaceholders(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}
