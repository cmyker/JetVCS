// Line diff (Myers) and three-way merge used by the merge tool.
export interface Hunk {
    aStart: number;
    aEnd: number;
    bStart: number;
    bEnd: number;
}

export type MergeChunk =
    | { type: 'equal'; lines: string[] }
    | { type: 'change'; kind: 'ours' | 'theirs' | 'both' | 'conflict'; base: string[]; ours: string[]; theirs: string[] };

const MAX_D = 4000;
/** Hunks that turn `a` into `b`, in ascending order. */
export function diffLines(a: readonly string[], b: readonly string[]): Hunk[] {
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre])
        pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf])
        suf++;
    const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
    const n = A.length, m = B.length;
    if (!n && !m)
        return [];
    if (!n || !m)
        return [{ aStart: pre, aEnd: pre + n, bStart: pre, bEnd: pre + m }];
    const off = n + m;
    const v = new Int32Array(2 * off + 2);
    const trace = [];
    let done = false;
    for (let d = 0; d <= off && !done; d++) {
        if (d > MAX_D)
            return [{ aStart: pre, aEnd: pre + n, bStart: pre, bEnd: pre + m }];
        trace.push(v.slice(off - d, off + d + 1));
        for (let k = -d; k <= d; k += 2) {
            let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && A[x] === B[y]) {
                x++;
                y++;
            }
            v[off + k] = x;
            if (x >= n && y >= m) {
                done = true;
                break;
            }
        }
    }
    // backtrack into matched pairs
    const pairs = [];
    let x = n, y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
        const t = trace[d];
        const at = (k: number) => (k < -d || k > d ? -1 : t[k + d]);
        const k = x - y;
        const prevK = (k === -d || (k !== d && at(k - 1) < at(k + 1))) ? k + 1 : k - 1;
        const prevX = d === 0 ? 0 : at(prevK), prevY = d === 0 ? 0 : prevX - prevK;
        while (x > prevX && y > prevY) {
            x--;
            y--;
            pairs.push([x, y]);
        }
        x = prevX;
        y = prevY;
    }
    pairs.reverse();
    const hunks = [];
    let ai = 0, bi = 0;
    for (const [pa, pb] of [...pairs, [n, m]]) {
        if (pa > ai || pb > bi)
            hunks.push({ aStart: pre + ai, aEnd: pre + pa, bStart: pre + bi, bEnd: pre + pb });
        ai = pa + 1;
        bi = pb + 1;
    }
    return hunks;
}
/** Splits `base`/`ours`/`theirs` into stable runs and change regions (like diff3). */
export function merge3(base: readonly string[], ours: readonly string[], theirs: readonly string[]): MergeChunk[] {
    const all = [
        ...diffLines(base, ours).map(h => ({ ...h, side: 0 })),
        ...diffLines(base, theirs).map(h => ({ ...h, side: 1 }))
    ].sort((p, q) => p.aStart - q.aStart || p.aEnd - q.aEnd);
    const out: MergeChunk[] = [];
    let pos = 0, i = 0;
    while (i < all.length) {
        const group = [all[i++]];
        const start = group[0].aStart;
        let end = group[0].aEnd;
        while (i < all.length && all[i].aStart <= end) {
            end = Math.max(end, all[i].aEnd);
            group.push(all[i++]);
        }
        if (start > pos)
            out.push({ type: 'equal', lines: base.slice(pos, start) });
        const side = (s: 0 | 1, lines: readonly string[]) => {
            const hs = group.filter(g => g.side === s);
            if (!hs.length)
                return base.slice(start, end);
            const first = hs[0], last = hs[hs.length - 1];
            return lines.slice(first.bStart - (first.aStart - start), last.bEnd + (end - last.aEnd));
        };
        const o = side(0, ours), t = side(1, theirs);
        const hasO = group.some(g => g.side === 0), hasT = group.some(g => g.side === 1);
        const kind = !hasT ? 'ours' : !hasO ? 'theirs' : same(o, t) ? 'both' : 'conflict';
        // Split shared runs out of concurrent additions and aligned replacements.
        // Never guess a base boundary across unequal replacements: ignoring both
        // choices there must still recover the complete original region.
        const differences = kind === 'conflict' ? diffLines(o, t) : [];
        const aligned = o.length === end - start && t.length === o.length &&
            differences.every(h => h.aStart === h.bStart && h.aEnd === h.bEnd);
        if (differences.length && (start === end || aligned)) {
            let offset = 0;
            const shared = (until: number) => {
                if (offset >= until) return;
                const lines = o.slice(offset, until);
                // Shared insertions are changes too. Undo must leave the base
                // intact, without treating following lines as replaced text.
                const original = aligned ? base.slice(start + offset, start + until) : [];
                if (!same(original, lines))
                    out.push({ type: 'change', kind: 'both', base: original, ours: lines, theirs: lines });
                else out.push({ type: 'equal', lines });
            };
            for (const h of differences) {
                shared(h.aStart);
                out.push({ type: 'change', kind, base: aligned ? base.slice(start + h.aStart, start + h.aEnd) : [],
                    ours: o.slice(h.aStart, h.aEnd), theirs: t.slice(h.bStart, h.bEnd) });
                offset = h.aEnd;
            }
            shared(o.length);
        } else {
            out.push({ type: 'change', kind, base: base.slice(start, end), ours: o, theirs: t });
        }
        pos = end;
    }
    if (pos < base.length)
        out.push({ type: 'equal', lines: base.slice(pos) });
    return out;
}
function same(a: readonly string[], b: readonly string[]) { return a.length === b.length && a.every((x, i) => x === b[i]); }
export function splitText(s: string) {
    const eol = /\r\n/.test(s) ? '\r\n' : '\n';
    if (!s)
        return { lines: [], eol, finalNewline: false };
    const lines = s.split(/\r?\n/);
    const finalNewline = lines[lines.length - 1] === '';
    if (finalNewline)
        lines.pop();
    return { lines, eol, finalNewline };
}
/**
 * Maps the line range [a, b) of one side of `hunks` (from diffLines(A, B)) onto the other side.
 * `touched` is true when a hunk changes lines inside the range (or inserts/deletes within it).
 */
export function mapRange(hunks: readonly Hunk[], a: number, b: number, from: 'A' | 'B') {
    const S = (h: Hunk) => from === 'B' ? h.bStart : h.aStart, E = (h: Hunk) => from === 'B' ? h.bEnd : h.aEnd;
    const S2 = (h: Hunk) => from === 'B' ? h.aStart : h.bStart, E2 = (h: Hunk) => from === 'B' ? h.aEnd : h.bEnd;
    const touched = b > a && hunks.some(h => S(h) < b && E(h) > a);
    const map = (p: number, end: boolean) => {
        let off = 0;
        for (const h of hunks) {
            // An insertion exactly at the start comes before the selection.
            // At the exclusive end it follows the selection.
            if (p === S(h) && S(h) === E(h))
                return end ? S2(h) : E2(h);
            if (p <= S(h))
                return p + off;
            if (p < E(h))
                return end ? E2(h) : S2(h);
            off = E2(h) - E(h);
        }
        return p + off;
    };
    const na = map(a, false);
    // An entirely removed block has no corresponding lines on the other side.
    const nb = b > a ? map(b, true) : na;
    return { a: na, b: nb, touched };
}
