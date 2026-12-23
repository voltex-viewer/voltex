// Maximum number of integer bits that can be represented exactly in a js number
const maxSafeBits: number = 53;

export enum NumberType {
    Float64 = 0,
    BigInt64 = 1,
    BigUint64 = 2,
}

export function getNumberType(channel: AbstractChannel): NumberType {
    // Javascript number cannot represent integers with > 53 bits exactly, so use a BigInt sequence for this
    if (channel.bitCount > maxSafeBits) {
        if (channel.dataType === DataType.IntLe || channel.dataType === DataType.IntBe) {
            return NumberType.BigInt64;
        } else if (channel.dataType === DataType.UintLe || channel.dataType === DataType.UintBe) {
            return NumberType.BigUint64;
        }
    }
    
    return NumberType.Float64;
}

export type SampleArray = Float64Array | BigInt64Array | BigUint64Array;

export function createSampleArray(channel: AbstractChannel, length: number): SampleArray {
    switch (getNumberType(channel)) {
        case NumberType.BigInt64: return new BigInt64Array(length);
        case NumberType.BigUint64: return new BigUint64Array(length);
        default: return new Float64Array(length);
    }
}

export enum ChannelType {
    Time = 0,
    Signal = 1,
    VirtualTime = 2,
    Unknown = 3,
}

export function isTimeChannel(type: ChannelType): boolean {
    return type === ChannelType.Time || type === ChannelType.VirtualTime;
}

export enum DataType {
    UintLe = 0,
    UintBe = 1,
    IntLe = 2,
    IntBe = 3,
    FloatLe = 4,
    FloatBe = 5,
    Unknown = 6,
}

export interface AbstractDataGroup {
    recordIdSize: number;
    groups: AbstractGroup[];
    totalRows?: number | undefined;
}

export interface AbstractGroup {
    recordId: number;
    dataBytes: number;
    invalidationBytes: number;
    channels: AbstractChannel[];
}

export interface AbstractChannel {
    name: string[];
    type: ChannelType;
    dataType: DataType;
    byteOffset: number;
    bitOffset: number;
    bitCount: number;
}

type SampleSink = { push(value: number | bigint): void };

/** Pushes each channel's samples to its sink. Records can be split across blocks. Throws if a record has an unknown ID. */
export async function readRecords(data: AbstractDataGroup, blocks: AsyncIterable<DataView<ArrayBuffer>>, sinks: ReadonlyMap<AbstractChannel, SampleSink>, onProgress?: () => void): Promise<void> {
    const groups = data.groups.filter(group => group.channels.length > 0);
    const split = data.recordIdSize === 0 ? sortedRecords(groups, sinks) : mixedRecords(groups, data.recordIdSize, sinks);
    let remainingRows = data.totalRows || Infinity;
    let partialRecord = new Uint8Array(0);
    for await (const block of blocks) {
        let bytes = new Uint8Array(block.buffer, block.byteOffset, block.byteLength);
        if (partialRecord.length > 0) {
            const joined = new Uint8Array(partialRecord.length + bytes.length);
            joined.set(partialRecord);
            joined.set(bytes, partialRecord.length);
            bytes = joined;
        }
        const { rows, bytesRead } = split(bytes, remainingRows);
        remainingRows -= rows;
        onProgress?.();
        if (remainingRows === 0) {
            return;
        }
        partialRecord = bytes.slice(bytesRead);
    }
}

type RecordSplitter = (bytes: Uint8Array<ArrayBuffer>, maxRows: number) => { rows: number; bytesRead: number };

function sortedRecords(groups: AbstractGroup[], sinks: ReadonlyMap<AbstractChannel, SampleSink>): RecordSplitter {
    if (groups.length !== 1) {
        throw new Error(`Expected one channel group in sorted data, found ${groups.length}`);
    }
    const recordSize = getRecordSize(groups[0]);
    const decode = groupDecoder(groups[0], sinks);
    return (bytes, maxRows) => {
        if (recordSize === 0) {
            throw new Error('Data found for records with no size');
        }
        const rows = Math.min(Math.floor(bytes.length / recordSize), maxRows);
        decode(bytes, rows);
        return { rows, bytesRead: rows * recordSize };
    };
}

const maxGatheredRows = 256;

// Decoding many records of the same group together is faster than decoding them one at a time
function mixedRecords(groups: AbstractGroup[], recordIdSize: number, sinks: ReadonlyMap<AbstractChannel, SampleSink>): RecordSplitter {
    const readId = recordIdReader(recordIdSize);
    const gatherers = new Map<number, { recordSize: number; add(bytes: Uint8Array, start: number): void; flush(): void }>();
    for (const group of groups) {
        if (gatherers.has(group.recordId)) {
            throw new Error(`Duplicate record ID found: ${group.recordId}`);
        }
        const recordSize = getRecordSize(group);
        if (!group.channels.some(channel => sinks.has(channel))) {
            gatherers.set(group.recordId, { recordSize, add: () => {}, flush: () => {} });
            continue;
        }
        const decode = groupDecoder(group, sinks);
        const gathered = new Uint8Array(recordSize * maxGatheredRows);
        let rows = 0;
        const flush = () => {
            decode(gathered, rows);
            rows = 0;
        };
        gatherers.set(group.recordId, {
            recordSize,
            add: (bytes, start) => {
                const to = rows * recordSize;
                for (let i = 0; i < recordSize; i++) {
                    gathered[to + i] = bytes[start + i];
                }
                if (++rows === maxGatheredRows) {
                    flush();
                }
            },
            flush,
        });
    }

    return (bytes, maxRows) => {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let rows = 0;
        let bytesRead = 0;
        while (rows < maxRows && bytesRead + recordIdSize <= bytes.length) {
            const id = readId(view, bytesRead);
            const gatherer = gatherers.get(id);
            if (!gatherer) {
                throw new Error(`Unknown record ID: ${id}`);
            }
            const start = bytesRead + recordIdSize;
            if (start + gatherer.recordSize > bytes.length) {
                break;
            }
            gatherer.add(bytes, start);
            bytesRead = start + gatherer.recordSize;
            rows++;
        }
        for (const gatherer of gatherers.values()) {
            gatherer.flush();
        }
        return { rows, bytesRead };
    };
}

function groupDecoder(group: AbstractGroup, sinks: ReadonlyMap<AbstractChannel, SampleSink>): (bytes: Uint8Array<ArrayBuffer>, rows: number) => void {
    const recordSize = getRecordSize(group);
    const channels = group.channels.flatMap(channel => {
        const sink = sinks.get(channel);
        return sink ? [{ channel, sink, decode: createBlockDecoder(channel) }] : [];
    });
    let columns: SampleArray[] = [];
    let capacity = 0;
    let firstRow = 0;
    return (bytes, rows) => {
        if (rows > capacity) {
            capacity = rows;
            columns = channels.map(({ channel }) => createSampleArray(channel, capacity));
        }
        channels.forEach(({ sink, decode }, c) => {
            const column = columns[c];
            if (rows > 0) {
                decode(bytes, recordSize, rows, firstRow, column);
            }
            for (let i = 0; i < rows; i++) {
                sink.push(column[i]);
            }
        });
        firstRow += rows;
    };
}

function getRecordSize(group: AbstractGroup): number {
    return group.dataBytes + group.invalidationBytes;
}

function recordIdReader(size: number): (view: DataView, offset: number) => number {
    switch (size) {
        case 1: return (view, offset) => view.getUint8(offset);
        case 2: return (view, offset) => view.getUint16(offset, true);
        case 4: return (view, offset) => view.getUint32(offset, true);
        case 8: return (view, offset) => Number(view.getBigUint64(offset, true));
        default: throw new Error(`Unsupported record ID size: ${size}`);
    }
}

/** Decodes one channel from records that are `recordSize` bytes each, into the start of `out`. */
export type BlockDecoder = (records: Uint8Array<ArrayBuffer>, recordSize: number, count: number, firstRow: number, out: SampleArray) => void;

export function createBlockDecoder(channel: AbstractChannel): BlockDecoder {
    const value = channel.type === ChannelType.VirtualTime ? 'firstRow + i' : valueExpression(channel);
    return new Function('records', 'recordSize', 'count', 'firstRow', 'out', `
        const view = new DataView(records.buffer, records.byteOffset, records.byteLength);
        for (let i = 0, offset = 0; i < count; i++, offset += recordSize) {
            out[i] = ${value};
        }`) as BlockDecoder;
}

function valueExpression({ dataType, byteOffset, bitOffset, bitCount }: AbstractChannel): string {
    const start = `offset + ${byteOffset}`;
    switch (dataType) {
        case DataType.FloatLe:
        case DataType.FloatBe: {
            if (bitOffset != 0) {
                throw new Error(`Unsupported bit offset ${bitOffset} for FloatLe`);
            }
            if (bitCount !== 32 && bitCount !== 64) {
                throw new Error(`Unsupported bit count ${bitCount} for FloatLe`);
            }
            return `view.getFloat${bitCount}(${start}, ${dataType === DataType.FloatLe})`;
        }
        case DataType.UintLe:
        case DataType.UintBe:
        case DataType.IntLe:
        case DataType.IntBe: {
            const littleEndian = (dataType === DataType.UintLe) || (dataType === DataType.IntLe);
            const isSigned = (dataType === DataType.IntLe) || (dataType === DataType.IntBe);
            const type = isSigned ? 'Int' : 'Uint';
            if (bitCount === 0) {
                return '0';
            }
            if (bitOffset == 0 && bitCount === 64) {
                return `view.getBig${type}64(${start}, ${littleEndian})`;
            }
            const size = Math.ceil((bitCount + bitOffset) / 8);
            // Reading bytes from the array is faster than using a DataView
            const bytes = Array.from({ length: size }, (_, i) => `records[${start} + ${littleEndian ? i : size - 1 - i}]`);
            if (bitCount + bitOffset <= 32) {
                const bits = bytes.map((byte, i) => `${byte} << ${i * 8}`).join(' | ');
                return `(${bits}) << ${32 - bitCount - bitOffset} ${isSigned ? '>>' : '>>>'} ${32 - bitCount}`;
            }
            // Bitwise operators only work on 32 bits, so wider values need BigInt
            const bits = bytes.map((byte, i) => `BigInt(${byte}) << ${i * 8}n`).join(' | ');
            const value = `BigInt.as${type}N(${bitCount}, (${bits}) >> ${bitOffset}n)`;
            return bitCount > maxSafeBits ? value : `Number(${value})`;
        }
        default:
            return '0';
    }
}
