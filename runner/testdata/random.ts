// Reports Math.random and crypto values as the keys of `actions`.
import type { Orders } from "../../engine/types.ts";

export default function (): Orders {
  const bytes = crypto.getRandomValues(new Uint32Array(2));
  const keys = [Math.random(), Math.random(), bytes[0], bytes[1]];
  return { actions: Object.fromEntries(keys.map((k) => [String(k), "stay"])) };
}
