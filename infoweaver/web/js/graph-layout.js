// 關聯圖的排列。純函式，不使用亂數，所以同一份資料每次的位置都相同。

export const NODE = { width: 164, height: 42 };
const GAP = 22; // 檔案之間至少留下的距離
const GROUP_GAP = 46;
const STEPS = 400;
const REPEL = 15000;

/** links 連在一起的檔案是一組。最大的在前，同樣大小時依 id。 */
export function groupsOf(links) {
  const near = new Map();
  for (const { ends: [a, b] } of links) {
    for (const [from, to] of [[a, b], [b, a]]) {
      if (!near.has(from.source_id)) near.set(from.source_id, new Set());
      near.get(from.source_id).add(to.source_id);
    }
  }
  const seen = new Set();
  const groups = [];
  for (const start of [...near.keys()].sort()) {
    if (seen.has(start)) continue;
    const group = [start];
    seen.add(start);
    for (const id of group) for (const next of [...near.get(id)].sort()) if (!seen.has(next)) { seen.add(next); group.push(next); }
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length || (a[0] < b[0] ? -1 : 1));
}

/** 把重疊的檔案沿著較短的方向推開，直到沒有重疊。 */
function separate(points, rounds) {
  for (let round = 0; round < rounds; round += 1) {
    let moved = false;
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const [a, b] = [points[i], points[j]];
        const x = NODE.width + GAP - Math.abs(a.x - b.x);
        const y = NODE.height + GAP - Math.abs(a.y - b.y);
        if (x <= 0.01 || y <= 0.01) continue;
        moved = true;
        if (y <= x) {
          const push = (a.y <= b.y ? -y : y) / 2;
          a.y += push;
          b.y -= push;
        } else {
          const push = (a.x <= b.x ? -x : x) / 2;
          a.x += push;
          b.x -= push;
        }
      }
    }
    if (!moved) return;
  }
}

/** 線穿過其他檔案時看不出兩端，所以把那個檔案推離這條線，並讓線往反方向移動。 */
function clearLines(points, pairs, strength) {
  for (const [a, b] of pairs) {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const length = dx * dx + dy * dy || 1;
    for (const p of points) {
      if (p === a || p === b) continue;
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length;
      if (t <= 0.02 || t >= 0.98) continue;
      const [x, y] = [p.x - a.x - dx * t, p.y - a.y - dy * t]; // 從線到檔案，和線垂直
      const distance = Math.hypot(x, y);
      const [nx, ny] = distance > 0.01 ? [x / distance, y / distance] : [-dy / Math.sqrt(length), dx / Math.sqrt(length)];
      const need = Math.abs(nx) * (NODE.width / 2 + 6) + Math.abs(ny) * (NODE.height / 2 + 6);
      if (distance >= need) continue;
      const push = (need - distance) * strength;
      p.x += nx * push; p.y += ny * push;
      for (const end of [a, b]) { end.x -= nx * push * 0.5; end.y -= ny * push * 0.5; }
    }
  }
}

/** 一組檔案：有 link 的互相靠近，其他的互相推開。 */
function arrange(ids, links) {
  const points = ids.map((id, i) => {
    const angle = (i / ids.length) * 2 * Math.PI;
    return { id, x: Math.cos(angle) * 60 * ids.length ** 0.6, y: Math.sin(angle) * 40 * ids.length ** 0.6 };
  });
  const at = new Map(points.map((p) => [p.id, p]));
  const pairs = links.map(({ ends }) => ends.map((end) => at.get(end.source_id))).filter(([a]) => a);
  for (let step = 0; step < STEPS; step += 1) {
    const heat = 1 - step / STEPS;
    for (const p of points) [p.dx, p.dy] = [0, 0];
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const [a, b] = [points[i], points[j]];
        // 檔名很寬，所以左右的距離以檔案的寬高比例換算。
        const x = (a.x - b.x) / 2.2;
        const y = a.y - b.y || 0.1;
        const force = REPEL / Math.max(x * x + y * y, 60);
        const length = Math.hypot(x, y);
        a.dx += (x / length) * force; a.dy += (y / length) * force;
        b.dx -= (x / length) * force; b.dy -= (y / length) * force;
      }
    }
    for (const [a, b] of pairs) {
      const [x, y] = [(b.x - a.x) * 0.045, (b.y - a.y) * 0.07];
      a.dx += x; a.dy += y;
      b.dx -= x; b.dy -= y;
    }
    for (const p of points) {
      const length = Math.hypot(p.dx, p.dy) || 1;
      const limit = Math.min(length, 26 * heat + 1);
      p.x += (p.dx / length) * limit;
      p.y += (p.dy / length) * limit;
    }
    if (step > STEPS / 2) clearLines(points, pairs, 0.25);
    separate(points, 2);
  }
  separate(points, 2000);
  const left = Math.min(...points.map((p) => p.x));
  const top = Math.min(...points.map((p) => p.y));
  return {
    points: points.map(({ id, x, y }) => ({ id, x: Math.round(x - left), y: Math.round(y - top) })),
    width: Math.ceil(Math.max(...points.map((p) => p.x)) - left + NODE.width),
    height: Math.ceil(Math.max(...points.map((p) => p.y)) - top + NODE.height),
  };
}

/** 整個檔案庫：每一組各自排列，再由左到右、由上到下放滿固定的寬度。回傳 { nodes, width, height }，x 與 y 是左上角。 */
export function libraryLayout(unordered, { width = 1080, margin = 12 } = {}) {
  const links = unordered.toSorted((a, b) => (a.id < b.id ? -1 : 1)); // 位置不受 link 的順序影響
  const shelves = [];
  for (const ids of groupsOf(links)) {
    const members = new Set(ids);
    const group = arrange(ids, links.filter(({ ends }) => members.has(ends[0].source_id)));
    const fitting = shelves.find((shelf) => shelf.used + GROUP_GAP + group.width <= width - 2 * margin && group.height <= shelf.height * 1.15);
    if (fitting) {
      fitting.groups.push({ ...group, x: fitting.used + GROUP_GAP });
      fitting.used += GROUP_GAP + group.width;
      fitting.height = Math.max(fitting.height, group.height);
    } else {
      shelves.push({ groups: [{ ...group, x: 0 }], used: group.width, height: group.height });
    }
  }
  const nodes = [];
  let top = margin;
  for (const { groups, height } of shelves) {
    for (const group of groups) for (const { id, x, y } of group.points) nodes.push({ id, x: margin + group.x + x, y: top + y, ...NODE });
    top += height + GROUP_GAP;
  }
  return { nodes, width: Math.max(width, ...shelves.map((s) => s.used + 2 * margin)), height: shelves.length ? top - GROUP_GAP + margin : 0 };
}

const within = (value, low, high) => Math.min(high, Math.max(low, value));

/** 一個檔案在左邊，相關的檔案依順序排在右邊，中間留給類型的文字。 */
export function fileLayout(center, others, width) {
  const row = NODE.height + 8;
  const height = Math.max(others.length * row, 2 * row);
  const left = Math.round(within(width * 0.28, 92, 190));
  const right = Math.round(within(width * 0.38, 120, 260));
  const first = (height - others.length * row) / 2;
  return {
    nodes: [
      { id: center, x: 0, y: Math.round((height - NODE.height) / 2), width: left, height: NODE.height },
      ...others.map((id, i) => ({ id, x: width - right, y: Math.round(first + i * row + 4), width: right, height: NODE.height })),
    ],
    width,
    height,
  };
}

/** 從方框中心往目標的線，在方框邊緣的位置。 */
export function edgeOf(box, target) {
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const [dx, dy] = [target.x + target.width / 2 - x, target.y + target.height / 2 - y];
  const ratio = Math.min(dx ? box.width / 2 / Math.abs(dx) : Infinity, dy ? box.height / 2 / Math.abs(dy) : Infinity, 1);
  return { x: x + dx * ratio, y: y + dy * ratio };
}
