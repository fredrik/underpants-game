// Answers with a reply of several megabytes.
import type { Orders } from "../../engine/types.ts";

export default function (): Orders {
  const actions: Record<string, string> = {};
  for (let i = 0; i < 300_000; i++) actions[i] = "north";
  return { actions: actions as Orders["actions"] };
}
