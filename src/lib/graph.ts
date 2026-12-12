interface Lane {
    hash: string;
    color: number;
}

export interface GraphEdge {
    x1: number;
    x2: number;
    y1: 0 | 0.5;
    y2: 0.5 | 1;
    color: number;
}

export interface GraphRow {
    col: number;
    color: number;
    width: number;
    edges: GraphEdge[];
}

/** Rows must be in topological order (children before parents). y is 0 (top), 0.5 (node), 1 (bottom). */
export function computeGraph(commits: readonly { hash: string; parents: readonly string[] }[]): GraphRow[] {
    const lanes: (Lane | null)[] = [];
    let nextColor = 0;
    const rows = [];
    const free = () => {
        const i = lanes.indexOf(null);
        return i === -1 ? lanes.length : i;
    };
    for (const c of commits) {
        const before = lanes.slice();
        const matching: number[] = [];
        before.forEach((l, i) => { if (l && l.hash === c.hash)
            matching.push(i); });
        let col: number;
        let color: number;
        if (matching.length) {
            col = matching[0];
            color = before[col]!.color;
        }
        else {
            col = free();
            color = nextColor++;
        }
        const edges: GraphEdge[] = [];
        before.forEach((l, i) => {
            if (!l)
                return;
            if (matching.includes(i))
                edges.push({ x1: i, y1: 0, x2: col, y2: 0.5, color: l.color });
            else
                edges.push({ x1: i, y1: 0, x2: i, y2: 1, color: l.color });
        });
        for (const i of matching)
            lanes[i] = null;
        let maxCol = Math.max(col, before.length - 1);
        c.parents.forEach((p, idx) => {
            const existing = lanes.findIndex(l => l && l.hash === p);
            if (existing > col && idx === 0) {
                // Keep the main line on the left: the lane to the right folds into this column.
                const pass = edges.find(e => e.x1 === existing && e.x2 === existing && e.y1 === 0 && e.y2 === 1);
                if (pass)
                    pass.x2 = col;
                lanes[col] = { hash: p, color };
                lanes[existing] = null;
                edges.push({ x1: col, y1: 0.5, x2: col, y2: 1, color });
            }
            else if (existing !== -1) {
                edges.push({ x1: col, y1: 0.5, x2: existing, y2: 1, color: lanes[existing]!.color });
            }
            else if (idx === 0) {
                while (lanes.length <= col)
                    lanes.push(null);
                lanes[col] = { hash: p, color };
                edges.push({ x1: col, y1: 0.5, x2: col, y2: 1, color });
            }
            else {
                const k = free();
                const nc = nextColor++;
                if (k === lanes.length)
                    lanes.push({ hash: p, color: nc });
                else
                    lanes[k] = { hash: p, color: nc };
                edges.push({ x1: col, y1: 0.5, x2: k, y2: 1, color: nc });
                maxCol = Math.max(maxCol, k);
            }
        });
        while (lanes.length && lanes[lanes.length - 1] === null)
            lanes.pop();
        maxCol = Math.max(maxCol, lanes.length - 1);
        rows.push({ col, color, width: maxCol + 1, edges });
    }
    return rows;
}
