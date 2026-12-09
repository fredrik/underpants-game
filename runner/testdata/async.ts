// Thinks asynchronously before answering.
import type { Orders, State } from "../../engine/types.ts";

export default async function (state: State): Promise<Orders> {
  await new Promise((resolve) => setTimeout(resolve, 5));
  await Promise.resolve();
  return { actions: { [state.gnomes[0].id]: "east" } };
}
