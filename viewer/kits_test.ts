import { assert, assertEquals } from "@std/assert";
import {
  COLOURS,
  DEFAULT_KITS,
  freeKit,
  isKit,
  kitColours,
  paintKit,
  rgb,
  seatKits,
} from "./browser/kits.js";
import { burrowLabels, gnomeLabels, mask } from "./kit_masks.ts";
import { decodePng, type Image } from "./png.ts";

const SPRITES = new URL("./browser/sprites/", import.meta.url);
const read = async (name: string) => decodePng(await Deno.readFile(new URL(name, SPRITES)));

Deno.test("each seat wears its team's kit, and a clash or a clan without one gets a spare", () => {
  const of = (...i: number[]) => i.map((k) => DEFAULT_KITS[k]);
  const drawn = (...i: number[]) => of(...i).map(kitColours);
  assertEquals(seatKits(of(4, 7, 0, 9)), drawn(4, 7, 0, 9));
  // The second team in kit 4 takes the first kit nobody in the game has.
  assertEquals(seatKits(of(4, 4, 0, 1)), drawn(4, 2, 0, 1));
  assertEquals(
    seatKits([undefined, DEFAULT_KITS[0], undefined, DEFAULT_KITS[2]]),
    drawn(1, 0, 3, 2),
  );
  assertEquals(seatKits([undefined, undefined, undefined, undefined]), drawn(0, 1, 2, 3));
  // A kit of a team's own design is kept as it is.
  const own = { hat: "neon-cyan", tunic: "charcoal" };
  assertEquals(seatKits([own, own, undefined, DEFAULT_KITS[0]]), [
    kitColours(own),
    ...drawn(1, 2, 0),
  ]);
});

Deno.test("a kit is drawn in its hat colour's hat shade and its tunic colour's tunic shade and accent", () => {
  assertEquals(kitColours({ hat: "white", tunic: "navy" }), {
    hat: "#e6e6e6",
    tunic: "#1f5a9e",
    accent: "#4a8fe0",
  });
  // A white or charcoal tunic takes its accent from the hat.
  assertEquals(kitColours({ hat: "neon-pink", tunic: "charcoal" }).accent, "#ff5ccc");
  assertEquals(kitColours({ hat: "charcoal", tunic: "white" }).accent, "#e6e6e6");
  assert(isKit({ hat: "red", tunic: "neon-green" }));
  assert(!isKit({ hat: "red", tunic: "#ff0000" }));
  assert(!isKit("red"));
});

Deno.test("there are sixteen colours, and a new team gets the ready-made kits first, then any free one", () => {
  assertEquals(COLOURS.length, 16);
  assertEquals(new Set(COLOURS.map((c) => c.id)).size, 16);
  assertEquals(freeKit([]), DEFAULT_KITS[0]);
  assertEquals(freeKit(DEFAULT_KITS.slice(0, 3)), DEFAULT_KITS[3]);
  const next = freeKit(DEFAULT_KITS)!;
  assert(!DEFAULT_KITS.some((k) => k.hat === next.hat && k.tunic === next.tunic));
  const all = COLOURS.flatMap((t) => COLOURS.map((h) => ({ hat: h.id, tunic: t.id })));
  assertEquals(freeKit(all), null);
});

Deno.test("any two ready-made kits differ clearly in hat or in tunic", () => {
  const apart = (a: string, b: string) => {
    const [x, y] = [rgb(a), rgb(b)];
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) > 90;
  };
  const kits = DEFAULT_KITS.map(kitColours);
  for (let i = 0; i < kits.length; i++) {
    for (let j = i + 1; j < kits.length; j++) {
      assert(apart(kits[i].hat, kits[j].hat) || apart(kits[i].tunic, kits[j].tunic), `${i} ${j}`);
    }
  }
});

Deno.test("the masks next to the sprites are the ones viewer/kit_masks.ts makes", async () => {
  for (
    const [sheet, kit, cells, w, labels] of [
      ["gnomes.png", "gnomes-kit.png", 12, 96, gnomeLabels],
      ["burrows.png", "burrows-kit.png", 2, 128, burrowLabels],
    ] as const
  ) {
    const made = mask(await read(sheet), cells, w, 96, labels);
    const kept = await read(kit);
    assertEquals([kept.width, kept.height], [made.width, made.height], kit);
    assert(
      made.data.every((v, i) => v === kept.data[i]),
      `${kit} is out of date: run viewer/kit_masks.ts`,
    );
  }
});

/** How far, on average over the cloth, the first row painted in `kit` is from row `row` of the sheet. */
function drift(sheet: Image, kitMask: Image, row: number, kit: number): number {
  const w = kitMask.width;
  const painted = sheet.data.slice(0, w * 96 * 4);
  paintKit(painted, kitMask.data, kitColours(DEFAULT_KITS[kit]));
  let sum = 0;
  let n = 0;
  for (let i = 0; i < painted.length; i += 4) {
    if (!kitMask.data[i + 3] || sheet.data[i + 3] < 255) continue;
    const o = row * w * 96 * 4 + i;
    sum += Math.hypot(...[0, 1, 2].map((c) => painted[i + c] - sheet.data[o + c]));
    n++;
  }
  return sum / n;
}

Deno.test("sky blue paints the sky blue row back as it was, and kits 1 to 3 close to their seat rows", async () => {
  const gnomes = await read("gnomes.png");
  const gnomesKit = await read("gnomes-kit.png");
  const burrows = await read("burrows.png");
  const burrowsKit = await read("burrows-kit.png");
  // Out of a distance of 441 between black and white. The seat rows were
  // shaded by hand, each hue a little differently, so kits 1 to 3 come close
  // to them but not all the way.
  for (let k = 0; k < 4; k++) {
    const most = k === 0 ? 8 : 60;
    const g = drift(gnomes, gnomesKit, k, k);
    const b = drift(burrows, burrowsKit, k, k);
    assert(g < most, `gnomes in kit ${k} are ${g.toFixed(1)} off`);
    assert(b < most, `burrows in kit ${k} are ${b.toFixed(1)} off`);
  }
});
