import { describe, it, expect } from 'vitest';
import { ChannelType, DataType, readRecords, type AbstractChannel, type AbstractGroup } from './decoder';

let seed = 1;
const random = () => (seed = Math.imul(seed, 1103515245) + 12345 & 0x7FFFFFFF) / 0x80000000;

function channel(dataType: DataType, byteOffset: number, bitOffset: number, bitCount: number, type = ChannelType.Signal): AbstractChannel {
    return { name: ['test'], type, dataType, byteOffset, bitOffset, bitCount };
}

function readBitByBit(bytes: Uint8Array, record: number, { dataType, byteOffset, bitOffset, bitCount }: AbstractChannel): number | bigint {
    const bigEndian = dataType === DataType.UintBe || dataType === DataType.IntBe;
    const signed = dataType === DataType.IntLe || dataType === DataType.IntBe;
    const size = Math.ceil((bitOffset + bitCount) / 8);
    let value = 0n;
    for (let bit = 0; bit < bitCount; bit++) {
        const position = bitOffset + bit;
        const byte = Math.floor(position / 8);
        const at = record + byteOffset + (bigEndian ? size - 1 - byte : byte);
        if (bytes[at] >> (position % 8) & 1) {
            value |= 1n << BigInt(bit);
        }
    }
    if (signed) {
        value = BigInt.asIntN(bitCount, value);
    }
    return bitCount > 53 ? value : Number(value);
}

function split(bytes: Uint8Array<ArrayBuffer>, size: number): DataView<ArrayBuffer>[] {
    const views: DataView<ArrayBuffer>[] = [];
    for (let i = 0; i < bytes.length; i += size) {
        views.push(new DataView(bytes.buffer, i, Math.min(size, bytes.length - i)));
    }
    return views;
}

async function* each<T>(items: T[]): AsyncGenerator<T> {
    yield* items;
}

const stride = 13;
const rows = 200;
const bytes = Uint8Array.from({ length: stride * rows }, () => Math.floor(random() * 256));

const integers: AbstractChannel[] = [];
for (const dataType of [DataType.UintLe, DataType.UintBe, DataType.IntLe, DataType.IntBe]) {
    for (const bitCount of [1, 7, 8, 12, 16, 24, 25, 31, 32, 33, 40, 48, 53, 54, 63, 64]) {
        for (const bitOffset of [0, 1, 7]) {
            integers.push(channel(dataType, 2, bitOffset, bitCount));
        }
    }
}

async function read(groups: AbstractGroup[], blocks: DataView<ArrayBuffer>[], recordIdSize = 0, totalRows?: number): Promise<(number | bigint)[][]> {
    const channels = groups.flatMap(group => group.channels);
    const values = channels.map((): (number | bigint)[] => []);
    const sinks = new Map(channels.map((c, i) => [c, { push: (v: number | bigint) => { values[i].push(v); } }]));
    await readRecords({ recordIdSize, groups, totalRows }, each(blocks), sinks);
    return values;
}

const group = (recordId: number, dataBytes: number, channels: AbstractChannel[]): AbstractGroup => ({ recordId, dataBytes, invalidationBytes: 0, channels });

const mixedGroups = [
    group(1, 2, [channel(DataType.UintLe, 0, 0, 16), channel(DataType.UintLe, 0, 0, 0, ChannelType.VirtualTime)]),
    group(3, 5, [channel(DataType.IntBe, 1, 0, 32)]),
    group(200, 9, [channel(DataType.UintLe, 1, 0, 64)]),
];

function mixedRecords(recordIdSize: number, count: number): { bytes: Uint8Array<ArrayBuffer>; expected: (number | bigint)[][]; ids: number[] } {
    const out: number[] = [];
    const ids: number[] = [];
    const expected: (number | bigint)[][] = [[], [], [], []];
    for (let i = 0; i < count; i++) {
        const { recordId, dataBytes, channels } = mixedGroups[Math.floor(random() * 3)];
        const record = Uint8Array.from({ length: dataBytes }, () => Math.floor(random() * 256));
        for (let b = 0; b < recordIdSize; b++) {
            out.push(b === 0 ? recordId : 0);
        }
        out.push(...record);
        ids.push(recordId);
        const first = recordId === 1 ? 0 : recordId === 3 ? 2 : 3;
        if (recordId === 1) {
            expected[1].push(expected[1].length);
        }
        expected[first].push(readBitByBit(record, 0, channels[0]));
    }
    return { bytes: Uint8Array.from(out), expected, ids };
}

describe.each([1, 5, 13, 100, 4096])('reading blocks of %i bytes', blockSize => {
    it('reads every integer layout', async () => {
        const expected = integers.map(c => Array.from({ length: rows }, (_, i) => readBitByBit(bytes, i * stride, c)));
        expect(await read([{ recordId: 0, dataBytes: 11, invalidationBytes: 2, channels: integers }], split(bytes, blockSize))).toEqual(expected);
    });

    it.each([1, 2, 4, 8])('reads mixed records with %i byte IDs', async recordIdSize => {
        const { bytes, expected } = mixedRecords(recordIdSize, 2000);
        expect(await read(mixedGroups, split(bytes, blockSize), recordIdSize)).toEqual(expected);
    });

    it('stops at the total number of rows', async () => {
        const sorted = await read([group(0, stride, [integers[0]])], split(bytes, blockSize), 0, 7);
        expect(sorted[0]).toHaveLength(7);
        const { bytes: mixed, ids } = mixedRecords(1, 20);
        const trailingBytes = [99, 99];
        const values = await read(mixedGroups, split(Uint8Array.from([...mixed, ...trailingBytes]), blockSize), 1, 20);
        expect(values[0]).toHaveLength(ids.filter(id => id === 1).length);
    });
});

it('skips records of groups that nothing is read from', async () => {
    const { bytes, expected } = mixedRecords(1, 50);
    const values: (number | bigint)[] = [];
    const sinks = new Map([[mixedGroups[1].channels[0], { push: (v: number | bigint) => { values.push(v); } }]]);
    await readRecords({ recordIdSize: 1, groups: mixedGroups }, each([new DataView(bytes.buffer)]), sinks);
    expect(values).toEqual(expected[2]);
});

it('rejects a record ID that no group has', async () => {
    await expect(read(mixedGroups, [new DataView(Uint8Array.of(7, 0, 0).buffer)], 1)).rejects.toThrow('Unknown record ID: 7');
});

it('decodes floats, virtual times and types without a number', async () => {
    const view = new DataView(new ArrayBuffer(stride * 3));
    for (let i = 0; i < 3; i++) {
        view.setFloat32(i * stride, i + 0.1, true);
        view.setFloat64(i * stride + 4, i - 0.1, false);
    }
    const channels = [
        channel(DataType.FloatLe, 0, 0, 32),
        channel(DataType.FloatBe, 4, 0, 64),
        channel(DataType.UintLe, 0, 0, 0, ChannelType.VirtualTime),
        channel(DataType.Unknown, 0, 0, 8),
    ];
    const expected = [[0, 1, 2].map(i => Math.fround(i + 0.1)), [0, 1, 2].map(i => i - 0.1), [0, 1, 2], [0, 0, 0]];
    expect(await read([group(0, stride, channels)], split(new Uint8Array(view.buffer), 20))).toEqual(expected);
});
