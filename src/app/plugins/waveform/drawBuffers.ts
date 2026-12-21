import { tileDuration, type Sample, type Tile } from '@voltex-viewer/plugin-api';
import { pieceGeometry, pieceKind, type LodView, type Piece } from './lod/lodView';
import type { EnumRuns } from './lod/enumRuns';

/** Points ready to draw. Times are stored relative to `base` because a full timestamp doesn't fit accurately in a float32. */
export interface BufferData {
    // (time - base, value) per point
    points: WebGLBuffer;
    // (start - base, end - base, min, max) per block
    blocks: WebGLBuffer;
    pointCount: number;
    blockCount: number;
    pointCapacity: number;
    blockCapacity: number;
    base: number;
    runs?: EnumRuns;
}

export const pointBytes = 8;
const blockBytes = 16;
// A guess of how much extra memory every buffer uses on top of its data.
const bufferOverhead = 4096;

function createBuffer(gl: WebGL2RenderingContext): WebGLBuffer {
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error('Failed to create WebGL buffer');
    return buffer;
}

export function createBufferData(gl: WebGL2RenderingContext): BufferData {
    return {
        points: createBuffer(gl),
        blocks: createBuffer(gl),
        pointCount: 0,
        blockCount: 0,
        pointCapacity: -1,
        blockCapacity: -1,
        base: 0,
    };
}

export function deleteBufferData(gl: WebGL2RenderingContext, data: BufferData): void {
    gl.deleteBuffer(data.points);
    gl.deleteBuffer(data.blocks);
}

// Allocates more than is needed so we don't have to reallocate on every update. Reallocating clears the buffer.
function reserve(gl: WebGL2RenderingContext, data: BufferData, points: number, blocks: number): void {
    if (points > data.pointCapacity) {
        const capacity = Math.max(256, 1 << Math.ceil(Math.log2(points)));
        gl.bindBuffer(gl.ARRAY_BUFFER, data.points);
        gl.bufferData(gl.ARRAY_BUFFER, capacity * pointBytes, gl.DYNAMIC_DRAW);
        data.pointCapacity = capacity;
    }
    if (blocks > data.blockCapacity) {
        const capacity = Math.max(64, 1 << Math.ceil(Math.log2(Math.max(1, blocks))));
        gl.bindBuffer(gl.ARRAY_BUFFER, data.blocks);
        gl.bufferData(gl.ARRAY_BUFFER, capacity * blockBytes, gl.DYNAMIC_DRAW);
        data.blockCapacity = capacity;
    }
}

export function uploadSamples(gl: WebGL2RenderingContext, data: BufferData, samples: readonly Sample[], base: number): void {
    reserve(gl, data, samples.length, 0);
    const points = new Float32Array(samples.length * 2);
    samples.forEach((s, i) => {
        points[i * 2] = s.time - base;
        points[i * 2 + 1] = s.value;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, data.points);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, points);
    data.pointCount = samples.length;
    data.blockCount = 0;
    data.base = base;
}

/** Uploads a point where each run starts, then one where the last ends */
export function uploadRuns(gl: WebGL2RenderingContext, data: BufferData, runs: EnumRuns, base: number): void {
    const samples: Sample[] = [];
    for (let i = 0; i < runs.count; i++) samples.push({ time: runs.start(i), value: runs.value(i) });
    const last = runs.count - 1;
    if (last >= 0 && runs.end(last) > runs.start(last)) samples.push({ time: runs.end(last), value: runs.value(last) });
    uploadSamples(gl, data, samples, base);
}

interface CachedPiece {
    // Holds all the points, followed by all the blocks
    buffer: WebGLBuffer | null;
    points: number;
    blocks: number;
    bytes: number;
}

/** Keeps pieces on the GPU so we don't have to upload them again every time the view changes. */
export class PieceCache {
    private readonly ids = new WeakMap<Tile, number>();
    private nextId = 0;
    // The least recently used piece comes first
    private readonly entries = new Map<string, CachedPiece>();
    private bytes = 0;

    constructor(private readonly gl: WebGL2RenderingContext, private readonly maxBytes = 64 * 1024 * 1024) {}

    get(piece: Piece, level: number, base: number, nullValue: number | undefined): CachedPiece {
        let id = this.ids.get(piece.tile);
        if (id === undefined) {
            id = this.nextId++;
            this.ids.set(piece.tile, id);
        }
        const key = `${id}:${piece.start}:${piece.end}:${pieceKind(piece, level)}:${base}`;
        let entry = this.entries.get(key);
        if (entry) {
            this.entries.delete(key);
        } else {
            entry = this.upload(piece, level, base, nullValue);
            this.bytes += entry.bytes;
        }
        this.entries.set(key, entry);
        return entry;
    }

    dispose(): void {
        for (const { buffer } of this.entries.values()) {
            this.gl.deleteBuffer(buffer);
        }
        this.entries.clear();
    }

    evict(): void {
        for (const [key, entry] of this.entries) {
            if (this.bytes <= this.maxBytes) break;
            if (entry.buffer) this.gl.deleteBuffer(entry.buffer);
            this.bytes -= entry.bytes;
            this.entries.delete(key);
        }
    }

    private upload(piece: Piece, level: number, base: number, nullValue: number | undefined): CachedPiece {
        const geometry = pieceGeometry(piece, level, nullValue);
        const { time, value, length, blocks, blockCount } = geometry;
        const data = new Float32Array(length * 2 + blockCount * 4);
        for (let i = 0; i < length; i++) {
            data[i * 2] = time[i] - base;
            data[i * 2 + 1] = value[i];
        }
        const at = length * 2;
        for (let i = 0; i < blockCount; i++) {
            data[at + i * 4] = blocks[i * 4] - base;
            data[at + i * 4 + 1] = blocks[i * 4 + 1] - base;
            data[at + i * 4 + 2] = blocks[i * 4 + 2];
            data[at + i * 4 + 3] = blocks[i * 4 + 3];
        }
        let buffer: WebGLBuffer | null = null;
        if (data.length > 0) {
            const gl = this.gl;
            buffer = createBuffer(gl);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        }
        return { buffer, points: length, blocks: blockCount, bytes: data.byteLength + bufferOverhead };
    }
}

// Changing the base means uploading every piece again, so we use a large number to make that rare
const baseTiles = 64;

/** Puts everything in the view into `data`, so that all the lines or blocks can be drawn with a single call. */
export function compact(gl: WebGL2RenderingContext, cache: PieceCache, data: BufferData, view: LodView, nullValue: number | undefined): void {
    const { pieces, level, before, after } = view;
    const baseDuration = tileDuration(level) * baseTiles;
    const base = pieces.length > 0 ? Math.floor(pieces[0].start / baseDuration) * baseDuration : 0;
    const cached = pieces.map(piece => cache.get(piece, level, base, nullValue));

    let pointCount = (before ? 1 : 0) + (after ? 1 : 0);
    let blockCount = 0;
    for (const c of cached) {
        pointCount += c.points;
        blockCount += c.blocks;
    }
    reserve(gl, data, pointCount, blockCount);

    let point = 0;
    const sample = (s: Sample) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, data.points);
        gl.bufferSubData(gl.ARRAY_BUFFER, point++ * pointBytes, new Float32Array([s.time - base, s.value]));
    };

    if (before) sample(before);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, data.points);
    for (const c of cached) {
        if (c.points === 0) continue;
        gl.bindBuffer(gl.COPY_READ_BUFFER, c.buffer);
        gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, point * pointBytes, c.points * pointBytes);
        point += c.points;
    }
    if (after) sample(after);

    if (blockCount > 0) {
        let block = 0;
        gl.bindBuffer(gl.COPY_WRITE_BUFFER, data.blocks);
        for (const c of cached) {
            if (c.blocks === 0) continue;
            gl.bindBuffer(gl.COPY_READ_BUFFER, c.buffer);
            gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, c.points * pointBytes, block * blockBytes, c.blocks * blockBytes);
            block += c.blocks;
        }
    }
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);

    data.pointCount = pointCount;
    data.blockCount = blockCount;
    data.base = base;
}
