/**
 * A Command Document (ADR-0035) as it is written: pretty, with a 2-space
 * indent and a trailing newline.
 *
 * The one serialiser behind both the CLI's `--json` stdout and the reporter's
 * `json` Report File, so the two stay byte-identical: `thymian lint --json`
 * prints exactly the bytes its `report.json` holds.
 */
export function serializeCommandDocument(document: unknown): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
