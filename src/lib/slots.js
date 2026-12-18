// Time slots = edge colouring of the seller-buyer meeting graph.
// Rule: nobody can be in two meetings in the same slot.
// For a bipartite graph, König's theorem guarantees this works with
// (max meetings any one company has) slots, so 5 slots always suffice when
// sellers have 5 meetings and buyers have at most 5. Never fails, never guesses.

/**
 * @param {{a: string, b: string}[]} meetings  a = seller id, b = buyer id
 * @param {number} slotCount
 * @returns {number[]} slot index for each meeting
 */
export function assignSlots(meetings, slotCount) {
  const at = new Map(); // node -> array[slot] = the node it meets in that slot, or null
  const slotsOf = (node) => {
    if (!at.has(node)) at.set(node, new Array(slotCount).fill(null));
    return at.get(node);
  };
  const freeSlot = (node) => slotsOf(node).indexOf(null);

  // Swap colours x <-> y along the alternating path that starts at `start` with an x edge.
  function flipPath(start, x, y) {
    const path = [];
    let node = start;
    let colour = x;
    for (;;) {
      const next = slotsOf(node)[colour];
      if (next == null) break;
      path.push([node, next, colour]);
      node = next;
      colour = colour === x ? y : x;
    }
    for (const [u, v, c] of path) {
      slotsOf(u)[c] = null;
      slotsOf(v)[c] = null;
    }
    for (const [u, v, c] of path) {
      const swapped = c === x ? y : x;
      slotsOf(u)[swapped] = v;
      slotsOf(v)[swapped] = u;
    }
  }

  for (const { a, b } of meetings) {
    const alpha = freeSlot(a);
    const beta = freeSlot(b);
    if (alpha === -1 || beta === -1) throw new Error(`Not enough slots for ${a} or ${b}`);
    let colour;
    if (slotsOf(b)[alpha] == null) colour = alpha;
    else if (slotsOf(a)[beta] == null) colour = beta;
    else {
      flipPath(b, alpha, beta); // frees alpha at b; never touches a (bipartite)
      colour = alpha;
    }
    slotsOf(a)[colour] = b;
    slotsOf(b)[colour] = a;
  }

  // Read the final colour of every meeting (flips may have changed earlier ones).
  return meetings.map(({ a, b }) => {
    const slot = slotsOf(a).indexOf(b);
    if (slot === -1 || slotsOf(b)[slot] !== a) throw new Error("slot assignment bug");
    return slot;
  });
}
