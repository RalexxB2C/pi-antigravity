/**
 * Pi tool name → the name the official agy CLI declares on the wire (captured 1.5.19).
 * Names outside this map are sent as-is.
 * shortcut: a static map, so a Pi/MCP tool literally named `read_file` would be
 * reported back as `read`; replace with a per-request map if that collides.
 */
const PI_TO_AGY = {
  read: "read_file",
  write: "write_file",
  edit: "edit_file",
  bash: "run_command",
} satisfies Record<string, string>;

const AGY_TO_PI = new Map(
  Object.entries(PI_TO_AGY).map(([piName, agyName]) => [agyName, piName] as const),
);

export function toAgyToolName(name: string): string {
  return (PI_TO_AGY as Record<string, string>)[name] ?? name;
}

/** Map a model-returned tool name back to the Pi tool that must run. */
export function toPiToolName(name: string): string {
  return AGY_TO_PI.get(name) ?? name;
}
