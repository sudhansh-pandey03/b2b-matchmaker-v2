// Min-cost max-flow (successive shortest paths with Dijkstra + potentials).
// Used to pick meetings: it maximizes the NUMBER of meetings first, then the
// total score, while respecting every capacity (5 per seller, N per buyer).
// Exact, not a heuristic, and fast for this size (~400 nodes, ~1,000 edges).

class MinHeap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(item) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

export class MinCostFlow {
  constructor(nodeCount) {
    this.n = nodeCount;
    this.adj = Array.from({ length: nodeCount }, () => []);
    this.edges = []; // edge i and i^1 are a forward/backward pair
  }

  /** Integer costs only. Returns the edge id so you can read its flow later. */
  addEdge(from, to, capacity, cost) {
    const id = this.edges.length;
    this.edges.push({ from, to, cap: capacity, cost, flow: 0 });
    this.edges.push({ from: to, to: from, cap: 0, cost: -cost, flow: 0 });
    this.adj[from].push(id);
    this.adj[to].push(id + 1);
    return id;
  }

  flowOn(edgeId) {
    return this.edges[edgeId].flow;
  }

  run(source, sink) {
    const { n, edges, adj } = this;
    const residual = (e) => e.cap - e.flow;

    // Bellman-Ford once, because costs can be negative (we use -score as cost).
    const pot = new Array(n).fill(Infinity);
    pot[source] = 0;
    for (let round = 0; round < n; round++) {
      let changed = false;
      for (const e of edges) {
        if (residual(e) > 0 && pot[e.from] !== Infinity && pot[e.from] + e.cost < pot[e.to]) {
          pot[e.to] = pot[e.from] + e.cost;
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (let i = 0; i < n; i++) if (pot[i] === Infinity) pot[i] = 0;

    let flow = 0;
    let cost = 0;
    for (;;) {
      // Dijkstra on reduced costs (all >= 0 thanks to the potentials).
      const dist = new Array(n).fill(Infinity);
      const via = new Array(n).fill(-1);
      dist[source] = 0;
      const heap = new MinHeap();
      heap.push([0, source]);
      while (heap.size) {
        const [d, u] = heap.pop();
        if (d > dist[u]) continue;
        for (const id of adj[u]) {
          const e = edges[id];
          if (residual(e) <= 0) continue;
          const nd = d + e.cost + pot[u] - pot[e.to];
          if (nd < dist[e.to]) {
            dist[e.to] = nd;
            via[e.to] = id;
            heap.push([nd, e.to]);
          }
        }
      }
      if (dist[sink] === Infinity) break; // no more augmenting paths

      for (let i = 0; i < n; i++) if (dist[i] !== Infinity) pot[i] += dist[i];

      let push = Infinity;
      for (let v = sink; v !== source; v = edges[via[v]].from) push = Math.min(push, residual(edges[via[v]]));
      for (let v = sink; v !== source; v = edges[via[v]].from) {
        const id = via[v];
        edges[id].flow += push;
        edges[id ^ 1].flow -= push;
        cost += push * edges[id].cost;
      }
      flow += push;
    }
    return { flow, cost };
  }
}
