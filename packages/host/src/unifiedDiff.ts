export function unifiedDiff(filePath: string, before: string, after: string): string {
  const beforeLines = before === '' ? [] : before.split('\n');
  const afterLines = after === '' ? [] : after.split('\n');
  let out = `--- a/${filePath}\n+++ b/${filePath}\n@@ -1,${beforeLines.length} +1,${afterLines.length} @@\n`;
  for (const l of beforeLines) out += `-${l}\n`;
  for (const l of afterLines) out += `+${l}\n`;
  return out;
}
