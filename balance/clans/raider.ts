// A reference clan that hunts carriers of giant underpants. Behind the scenes
// only: it shows whether a convoy can be robbed, and whether robbing pays.
//
// It plays as the fighter clan does, and on top of that:
// - every clan always sees where every giant underpants is, so when another
//   clan carries one, it sends a pack of its healthy empty-handed gnomes after
//   the carrier. The pack waits a few tiles off until it is big enough to beat
//   the escort, then closes in. A carrier has 3 HP and deals no damage, and
//   each fighter next to it takes 1 a turn.
// - giant underpants on the ground, dropped by a knocked-out carrier or not,
//   it brings home itself with a convoy, as the hauler does (see convoy.ts).

import type { Action, EnemyGnome, Orders, State } from "../../engine/types.ts";
import { Board, CONVOY_DEFAULTS, Memory, planConvoy, untangle, VISION } from "./convoy.ts";

const RECRUIT_UP_TO = 8;
const LAST_RECRUIT_BEFORE_END = 80;
const RECRUIT_COST = 3;
const STALE_AFTER = 40;
/** How far a gnome will go to hunt an ordinary carrier. */
const HUNT_RANGE = 4;
const HUNTERS_PER_CARRIER = 2;
const GUARD_RANGE = 3;
const BRAWL_RANGE = 3;
/** How far a gnome will go after a carrier of giant underpants. */
const GIANT_HUNT_RANGE = 40;
/** The most gnomes sent after one carrier of giant underpants. */
const GIANT_HUNTERS = 5;
/** Hunters gather this far from an escorted carrier before closing in. */
const STAGING = 3;

const memory = new Memory();

export default function (state: State): Orders {
  memory.remember(state);
  const board = new Board(state, memory);
  const { size, blocked, homeDist, doorstep } = board;
  const fighters = state.enemies.filter((e) => !e.carrying);

  // Carriers keep off tiles next to enemy fighters when there is another way.
  const risky = blocked.slice();
  for (const e of fighters) for (const k of board.ring(board.key(e))) risky[k] = 1;
  for (const k of doorstep) risky[k] = blocked[k];
  const safeHomeDist = board.distances(doorstep, risky);

  // Giant underpants: the convoy first, then the hunt.
  const convoy = planConvoy(board, { ...CONVOY_DEFAULTS, maxHaul: 70 });
  const plans = convoy.plans;
  const busy = new Set(convoy.members);
  huntGiants(board, plans, busy);

  const headedFor = new Map<number, number>();
  const exploring: number[] = [];
  const hunters = new Map<string, number>();
  const engaged = new Set<string>();
  const enemyKey = (e: EnemyGnome) => `${e.clan}:${e.id}`;
  const chase = (k: number, goal: number): Action[] => {
    if (board.apart(k, goal) <= 1) return ["stay"];
    return board.choices(k, board.distancesTo(goal));
  };

  const healthy = state.gnomes.filter((g) => !g.carrying && g.hp >= 2);
  const rest = state.gnomes.filter((g) => !busy.has(g.id))
    .sort((a, b) => Number(b.carrying) - Number(a.carrying) || a.id - b.id);
  for (const g of rest) {
    const k = board.key(g);
    if (g.carrying) {
      const safe = safeHomeDist[k] >= 0;
      plans.set(g.id, board.choices(k, safe ? safeHomeDist : homeDist, safe ? risky : blocked));
      continue;
    }
    // Hurt gnomes go home, and heal 1 HP a turn next to the burrow.
    if (g.hp <= 1 || (g.hp < 3 && homeDist[k] === 0)) {
      plans.set(g.id, homeDist[k] === 0 ? ["stay"] : board.choices(k, homeDist));
      continue;
    }
    const near = fighters.filter((e) => board.apart(board.key(e), k) <= 1);
    if (memory.piles.has(k) && near.length === 0) {
      plans.set(g.id, ["pickup"]);
      headedFor.set(k, (headedFor.get(k) ?? 0) + 1);
      continue;
    }

    // Hunt: the nearest enemy carrier in range that still wants a hunter.
    let prey: EnemyGnome | null = null, preyD = Infinity;
    for (const e of state.enemies) {
      if (!e.carrying || (hunters.get(enemyKey(e)) ?? 0) >= HUNTERS_PER_CARRIER) continue;
      const d = board.apart(board.key(e), k);
      if (d <= HUNT_RANGE && d < preyD) [prey, preyD] = [e, d];
    }
    if (prey) {
      hunters.set(enemyKey(prey), (hunters.get(enemyKey(prey)) ?? 0) + 1);
      plans.set(g.id, chase(k, carrierNext(board, prey)));
      continue;
    }

    // Guard: go for an enemy fighter close to one of our carriers.
    const threat = fighters.find((e) =>
      !engaged.has(enemyKey(e)) && board.apart(board.key(e), k) <= GUARD_RANGE + 2 &&
      state.gnomes.some((c) => c.carrying && board.apart(board.key(c), board.key(e)) <= GUARD_RANGE)
    );
    // Brawl: an enemy fighter nearby, where we have more healthy gnomes than they have gnomes.
    const brawl = threat ?? fighters.find((e) => {
      const ek = board.key(e);
      if (engaged.has(enemyKey(e)) || board.apart(ek, k) > BRAWL_RANGE) return false;
      const ours = healthy.filter((o) => board.apart(board.key(o), ek) <= BRAWL_RANGE).length;
      const theirs = state.enemies.filter((o) => board.apart(board.key(o), ek) <= BRAWL_RANGE)
        .length;
      return ours > theirs;
    });
    if (brawl) {
      engaged.add(enemyKey(brawl));
      plans.set(g.id, chase(k, board.key(brawl)));
      continue;
    }
    if (near.length > 0 && g.hp >= 2) {
      plans.set(g.id, ["stay"]);
      continue;
    }

    // Gather, as the starter does.
    const fromHere = board.distances([k]);
    let target = -1, best = Infinity;
    for (const [p, underpants] of memory.piles) {
      const d = fromHere[p];
      if (d >= 0 && d < best && (headedFor.get(p) ?? 0) < underpants && !board.enemyAt.has(p)) {
        target = p;
        best = d;
      }
    }
    if (target >= 0) {
      headedFor.set(target, (headedFor.get(target) ?? 0) + 1);
    } else {
      // Explore, leaning towards the middle of the map, where laundry is likelier.
      let bestScore = Infinity;
      const mid = (size - 1) / 2;
      for (let t = 0; t < size * size; t++) {
        const d = fromHere[t];
        const fresh = memory.seenAt[t] > 0 && state.turn - memory.seenAt[t] < STALE_AFTER;
        if (d <= 0 || fresh) continue;
        const { x, y } = board.pos(t);
        const score = d + 0.5 * Math.max(Math.abs(x - mid), Math.abs(y - mid));
        if (score >= bestScore) continue;
        if (!exploring.some((e) => board.apart(e, t) <= 2 * VISION)) {
          [target, bestScore] = [t, score];
        }
      }
      if (target >= 0) exploring.push(target);
    }
    plans.set(g.id, target >= 0 ? board.choices(k, board.distances([target])) : ["stay"]);
  }

  const order = [
    ...state.gnomes.filter((g) => convoy.locked.has(g.id)),
    ...state.gnomes.filter((g) => busy.has(g.id) && !convoy.locked.has(g.id)),
    ...rest,
  ];
  const actions = untangle(board, order, plans, convoy.locked);

  const clanSize = state.gnomes.length + state.sleeping.length;
  const recruit = clanSize < RECRUIT_UP_TO &&
    state.turn <= state.turns - LAST_RECRUIT_BEFORE_END &&
    state.stashes[state.clan] >= RECRUIT_COST;
  return { actions, recruit };
}

/**
 * Sends packs after other clans' carriers of giant underpants. Hunters are
 * healthy, empty-handed and not in the convoy. Against an escorted carrier
 * they wait a few tiles off until enough of them are there.
 */
function huntGiants(board: Board, plans: Map<number, Action[]>, busy: Set<number>) {
  const { state } = board;
  for (const giant of state.giants) {
    if (!giant.carrier || giant.carrier.clan === state.clan) continue;
    const at = board.key(giant);
    const owner = giant.carrier.clan;
    const ownerDoor = board.ring(board.key(state.burrows[owner])).filter((k) => !board.blocked[k]);
    const toTheirHome = board.distances(ownerDoor)[at];
    const dist = board.distancesTo(at);
    const pack = state.gnomes
      .filter((g) => !busy.has(g.id) && !g.carrying && g.hp >= 2)
      .map((g) => ({ g, d: dist[board.key(g)] }))
      .filter(({ d }) => d >= 0 && d <= GIANT_HUNT_RANGE)
      // Only those that can get there before it is home.
      .filter(({ d }) => toTheirHome < 0 || d <= toTheirHome * 2 + 2)
      .sort((a, b) => a.d - b.d)
      .slice(0, GIANT_HUNTERS);
    if (pack.length === 0) continue;
    // Escorts we can see; one out of view is taken to have the full two.
    const seen = state.enemies.some((e) => board.key(e) === at);
    const escorts = seen
      ? state.enemies.filter((e) =>
        e.clan === owner && board.key(e) !== at && board.apart(board.key(e), at) <= 1
      ).length
      : 2;
    const needed = escorts === 0 ? 1 : escorts + 1;
    if (pack.length < Math.min(needed, 2)) continue;
    const close = pack.filter(({ g }) => board.apart(board.key(g), at) <= STAGING).length;
    const strike = close >= needed || (toTheirHome >= 0 && toTheirHome <= 4);
    const around = board.ring(at).filter((k) => !board.blocked[k]);
    for (const { g } of pack) {
      busy.add(g.id);
      const k = board.key(g);
      if (board.apart(k, at) <= 1) plans.set(g.id, ["stay"]);
      else if (!strike && board.apart(k, at) <= STAGING) plans.set(g.id, ["stay"]);
      else plans.set(g.id, board.towards(k, around));
    }
  }
}

/** Where an enemy carrier will most likely be next turn: a step towards its own burrow. */
function carrierNext(board: Board, e: EnemyGnome): number {
  const b = board.state.burrows[e.clan];
  const k = board.key(e);
  if (board.apart(k, board.key(b)) <= 1) return k;
  let best = k, bestD = Math.abs(e.x - b.x) + Math.abs(e.y - b.y);
  for (const n of board.ring(k)) {
    const { x, y } = board.pos(n);
    if (Math.abs(x - e.x) + Math.abs(y - e.y) !== 1) continue;
    const d = Math.abs(x - b.x) + Math.abs(y - b.y);
    if (!board.blocked[n] && d < bestD) [best, bestD] = [n, d];
  }
  return best;
}
