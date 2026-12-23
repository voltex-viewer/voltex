import { tileDuration, type Sample, type Signal, type Tile } from '@voltex-viewer/plugin-api';
import { baseLevel, coverView, hasDataUntil, isRawTile, lodLevel, tileSample } from '@voltex-viewer/signal-utils';

export interface LodGeometry {
    time: Float64Array;
    value: Float64Array;
    // Value changes since the previous point, NaN where unknown
    changes: Float64Array;
    // Exact values for 64-bit sources, otherwise null
    exact: (bigint | undefined)[] | null;
    length: number;
    // [start, end, min, max] per block
    blocks: Float64Array;
    blockCount: number;
}

/** The part of a tile that we draw. It is never wider than a tile at the view's level. */
export interface Piece {
    tile: Tile;
    level: number;
    start: number;
    end: number;
}

const maxFinerLevels = 3;
const maxLoading = 8;
// Tiles are numbered from time 0, so the numbers get very large for small tiles at late times. Above 2^53, adding 1 to a
// number can leave it unchanged, so a loop over the tiles would never end. This leaves room for the finer levels too.
const maxTileIndex = Math.pow(2, 50);

export class LodView {
    private shownPieces: Piece[] = [];
    private readonly loading = new Set<string>();
    private readonly writer = new GeometryWriter();
    private joined = 0;
    /** Increases every time the pieces change. It is 0 until there is something to draw. */
    version = 0;
    level = 0;
    /** True when every sample in the pieces on screen is a point */
    raw = true;
    // The lines into and out of the view, which zoomed in far may be all there is to draw
    before: Sample | null = null;
    after: Sample | null = null;

    constructor(private readonly signal: Signal) {}

    get pieces(): readonly Piece[] {
        return this.shownPieces;
    }

    /** All the points and blocks in the view, or null if nothing has loaded yet. */
    get geometry(): LodGeometry | null {
        if (this.version === 0) return null;
        if (this.joined !== this.version) {
            join(this.shownPieces, this.level, this.before, this.after, this.signal.null, this.writer);
            this.joined = this.version;
        }
        return this.writer;
    }

    pointsBetween(start: number, end: number): number {
        let count = 0;
        for (const { tile, start: from, end: to } of this.shownPieces) {
            const a = Math.max(start, from);
            const b = Math.min(end, to);
            if (a < b) count += lowerBound(tile.time, b) - lowerBound(tile.time, a);
        }
        return count;
    }

    update(start: number, end: number, pxPerSecond: number, deadline: number): { changed: boolean; busy: boolean } {
        const signal = this.signal;
        const furthest = Math.max(Math.abs(start), Math.abs(end));
        const minLevel = Math.ceil(Math.log2(furthest / tileDuration(0) / maxTileIndex));
        const level = Math.max(lodLevel(pxPerSecond), minLevel);
        const duration = tileDuration(level);
        const [dataStart, dataEnd] = signal.timeRange;

        let busy = false;
        const fetch = (level: number, index: number): void => {
            const cached = signal.peek(level, index);
            const key = `${level}:${index}`;
            if ((cached && cached.completeUntil >= dataEnd) || this.loading.has(key)) return;
            if (busy || this.loading.size >= maxLoading || performance.now() >= deadline) {
                busy = true;
                return;
            }
            const result = signal.tile(level, index);
            if (!(result instanceof Promise)) return;
            this.loading.add(key);
            // The signal says when tiles load, and logs failures
            result.catch(() => {}).finally(() => this.loading.delete(key));
        };

        // Kept up to date so there's always a coarser tile to stand in
        if (dataStart <= dataEnd) {
            const base = Math.max(level, baseLevel(dataStart, dataEnd));
            const baseDuration = tileDuration(base);
            for (let index = Math.floor(dataStart / baseDuration); index <= Math.floor(dataEnd / baseDuration); index++) {
                fetch(base, index);
            }
        }

        const pieces: Piece[] = [];
        let complete = true;
        for (const cover of coverView(signal, start, end, level)) {
            if ('raw' in cover) {
                // A raw tile can be much wider than the screen when zoomed in, so split it into smaller pieces
                for (let index = cover.first; index <= cover.last; index++) {
                    pieces.push({ tile: cover.raw.tile, level: cover.level, start: index * duration, end: (index + 1) * duration });
                }
                continue;
            }
            const { index, coarse } = cover;
            fetch(level, index);
            const tileStart = index * duration;
            const tileEnd = (index + 1) * duration;
            const shown = this.drawable(level, index) ?? this.finer(level, index, maxFinerLevels)
                ?? (coarse ? [{ tile: coarse.cached.tile, level: coarse.level, start: tileStart, end: tileEnd }] : null);
            if (shown) {
                pieces.push(...shown);
            } else if (tileStart < end && tileEnd > start) {
                complete = false;
            }
        }

        if (!complete || samePieces(pieces, this.shownPieces)) {
            return { changed: false, busy };
        }
        this.shownPieces = pieces;
        this.level = level;
        // The margins either side are off screen, so don't decide whether what's shown is raw
        this.raw = pieces.every(p => !(p.end > start && p.start < end) || isRawTile(p.tile));
        this.before = pieces.length > 0 ? sampleBefore(pieces[0]) : null;
        this.after = pieces.length > 0 ? sampleAfter(pieces[pieces.length - 1]) : null;
        this.version++;
        return { changed: true, busy };
    }

    // An out-of-date tile would leave a gap before newer data, except at the end of the data
    private drawable(level: number, index: number): Piece[] | null {
        const cached = this.signal.peek(level, index);
        const tileEnd = (index + 1) * tileDuration(level);
        if (!cached || !(hasDataUntil(cached, tileEnd, this.signal) || tileEnd > this.signal.timeRange[1])) return null;
        return [{ tile: cached.tile, level, start: index * tileDuration(level), end: tileEnd }];
    }

    private finer(level: number, index: number, depth: number): Piece[] | null {
        if (depth === 0) return null;
        const pieces: Piece[] = [];
        for (const child of [2 * index, 2 * index + 1]) {
            const shown = this.drawable(level - 1, child) ?? this.finer(level - 1, child, depth - 1);
            if (!shown) return null;
            pieces.push(...shown);
        }
        return pieces;
    }
}

function samePieces(a: Piece[], b: Piece[]): boolean {
    return a.length === b.length && a.every((p, i) => p.tile === b[i].tile && p.start === b[i].start && p.end === b[i].end);
}

function grow(array: Float64Array, length: number): Float64Array<ArrayBuffer> {
    const grown = new Float64Array(length);
    grown.set(array);
    return grown;
}

// Reused between joins, so the arrays only grow
class GeometryWriter implements LodGeometry {
    time = new Float64Array(1024);
    value = new Float64Array(1024);
    changes = new Float64Array(1024);
    exact: (bigint | undefined)[] | null = null;
    length = 0;
    blocks = new Float64Array(4 * 64);
    blockCount = 0;
    private samplesMissing = false;

    reset(): void {
        this.length = 0;
        this.samplesMissing = false;
        this.exact = null;
        this.blockCount = 0;
    }

    points({ tile, start, end }: Piece): void {
        const { time, value, changes, exact } = tile;
        const from = lowerBound(time, start);
        const to = lowerBound(time, end);
        this.reserve(to - from);
        for (let i = from; i < to; i++) {
            this.write(time[i], value[i], changes[i], exact?.[i]);
        }
    }

    // A column with several points was drawn as a vertical stroke, so stretched it becomes a block spanning its
    // points and the lines into it from adjacent columns
    coarse(piece: Piece, nullValue: number | undefined): void {
        const { tile: { time, value, exact }, start, end } = piece;
        const width = Math.pow(2, piece.level);
        const columnOf = (i: number) => Math.floor(time[i] / width);
        const addPoint = (i: number) => {
            if (time[i] >= start && time[i] < end) {
                this.point({ time: time[i], value: value[i], exact: exact?.[i] }, NaN);
            }
        };

        // Many pieces share a coarse tile, so only look at this piece's columns
        let first = lowerBound(time, Math.floor(start / width) * width);
        let column = columnOf(first);
        while (first < time.length && column * width < end) {
            let last = first + 1;
            while (last < time.length && columnOf(last) === column) last++;
            const next = columnOf(last);

            addPoint(first);
            if (last - first > 1) {
                // Include the points either side if they're in the next column over
                const from = first > 0 && columnOf(first - 1) === column - 1 ? first - 1 : first;
                const to = next === column + 1 ? last + 1 : last;
                let min = Infinity;
                let max = -Infinity;
                let drawn = false;
                for (let i = from; i < to; i++) {
                    if (value[i] === nullValue) continue;
                    min = Math.min(min, value[i]);
                    max = Math.max(max, value[i]);
                    drawn = true;
                }
                if (drawn) {
                    this.block(Math.max(start, column * width), Math.min(end, (column + 1) * width), min, max);
                }
                addPoint(last - 1);
            }
            first = last;
            column = next;
        }

        // Coarse tiles leave out some samples, so we don't know how many changes there are before the next point
        this.samplesMissing = true;
    }

    point(point: Sample, changes: number): void {
        this.reserve(1);
        this.write(point.time, point.value, changes, point.exact);
    }

    block(start: number, end: number, min: number, max: number): void {
        const offset = this.blockCount * 4;
        if (offset + 4 > this.blocks.length) this.blocks = grow(this.blocks, this.blocks.length * 2);
        this.blocks[offset] = start;
        this.blocks[offset + 1] = end;
        this.blocks[offset + 2] = min;
        this.blocks[offset + 3] = max;
        this.blockCount++;
    }

    private reserve(count: number): void {
        const needed = this.length + count;
        if (needed <= this.value.length) return;
        const capacity = Math.max(needed, this.value.length * 2);
        this.time = grow(this.time, capacity);
        this.value = grow(this.value, capacity);
        this.changes = grow(this.changes, capacity);
    }

    private write(time: number, value: number, changes: number, exact: bigint | undefined): void {
        this.time[this.length] = time;
        this.value[this.length] = value;
        this.changes[this.length] = this.samplesMissing ? NaN : changes;
        this.samplesMissing = false;
        if (exact !== undefined && this.exact === null) this.exact = new Array<bigint | undefined>(this.length).fill(undefined);
        this.exact?.push(exact);
        this.length++;
    }
}

// Coarser than the view, the points of a tile that isn't raw are a summary, so stretched they become blocks
function drawsPoints(piece: Piece, level: number): boolean {
    return isRawTile(piece.tile) || piece.level <= level;
}

function join(pieces: readonly Piece[], level: number, before: Sample | null, after: Sample | null, nullValue: number | undefined, out: GeometryWriter): LodGeometry {
    out.reset();
    if (before) {
        out.point(before, NaN);
    }
    for (const piece of pieces) {
        if (drawsPoints(piece, level)) {
            out.points(piece);
        } else {
            out.coarse(piece, nullValue);
        }
    }
    if (after) {
        const previous = out.length > 0 ? out.value[out.length - 1] : NaN;
        out.point(after, after.value !== previous ? 1 : 0);
    }
    return out;
}

const pieceWriter = new GeometryWriter();

/** The returned object is reused, so its contents change the next time this is called. */
export function pieceGeometry(piece: Piece, level: number, nullValue: number | undefined): LodGeometry {
    pieceWriter.reset();
    if (drawsPoints(piece, level)) pieceWriter.points(piece);
    else pieceWriter.coarse(piece, nullValue);
    return pieceWriter;
}

export function pieceKind(piece: Piece, level: number): 'points' | 'coarse' {
    return drawsPoints(piece, level) ? 'points' : 'coarse';
}

function sampleBefore({ tile, start }: Piece): Sample | null {
    const i = lowerBound(tile.time, start) - 1;
    return i >= 0 ? tileSample(tile, i) : tile.before;
}

function sampleAfter({ tile, end }: Piece): Sample | null {
    const i = lowerBound(tile.time, end);
    return i < tile.time.length ? tileSample(tile, i) : tile.after;
}

function lowerBound(time: Float64Array, t: number): number {
    let lo = 0;
    let hi = time.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (time[mid] < t) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}
