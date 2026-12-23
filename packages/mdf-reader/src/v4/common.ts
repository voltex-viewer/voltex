import { BufferedFileReader } from '../bufferedFileReader';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export interface Link<T> {
    __brand: "<T>",
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export interface NonNullLink<T> {
    __brand: "<T>",
    __nonNull: true,
}

export type MaybeLinked<T, TMode extends 'linked' | 'instanced'> = TMode extends 'linked' ? Link<T> : T;

export function newLink<T>(value: bigint): Link<T> {
    return value as unknown as Link<T>;
}

export function newNonNullLink<T>(value: bigint): NonNullLink<T> {
    return value as unknown as NonNullLink<T>;
}

export function getLink<T>(link: Link<T> | NonNullLink<T>): bigint {
    return link as unknown as bigint;
}

export function isNonNullLink<T>(link: Link<T>): link is NonNullLink<T> {
    return getLink(link) !== 0n;
}

export interface GenericBlockHeader {
    type: string;
    length: bigint;
    linkCount: bigint;
}

export interface GenericBlock extends GenericBlockHeader {
    buffer: DataView<ArrayBuffer>;
    links: Link<unknown>[];
}

function parseBlockHeader(view: DataView<ArrayBuffer>, expectedType?: string | string[]): GenericBlockHeader {
    const type = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (expectedType !== undefined && (Array.isArray(expectedType) ? !expectedType.includes(type) : type !== expectedType)) {
        throw new Error(`Invalid block tag: "${type}"`);
    }
    return {
        type,
        length: view.getBigUint64(8, true),
        linkCount: view.getBigUint64(16, true),
    };
}

function parseBlock(header: GenericBlockHeader, payload: DataView<ArrayBuffer>): GenericBlock {
    const links: Link<unknown>[] = [];
    const linkBytes = Number(header.linkCount) * 8;
    for (let offset = 0; offset < linkBytes; offset += 8) {
        links.push(newLink(payload.getBigUint64(offset, true)));
    }
    return {
        type: header.type,
        length: header.length,
        linkCount: header.linkCount,
        buffer: new DataView(payload.buffer, payload.byteOffset + linkBytes, payload.byteLength - linkBytes),
        links,
    };
}

/** Returns null for a null link, or undefined if the block isn't in memory. The block's buffer is a view of the reader's cache. */
export function peekBlock<T>(link: Link<T>, reader: BufferedFileReader, expectedType?: string | string[]): GenericBlock | null | undefined {
    const fileOffset = Number(getLink(link));
    if (fileOffset === 0) {
        return null;
    }
    const headerView = reader.peek(fileOffset, 24);
    if (!headerView) {
        return undefined;
    }
    const header = parseBlockHeader(headerView, expectedType);
    const payload = reader.peek(fileOffset + 24, Number(header.length) - 24);
    return payload && parseBlock(header, payload);
}

export async function readBlockHeader<T>(link: Link<T>, reader: BufferedFileReader, expectedType?: string | string[]): Promise<GenericBlockHeader> {
    const offset = Number(getLink(link));
    return parseBlockHeader(new DataView(await reader.readBytes(offset, 24)), expectedType);
}

export async function readBlock<T>(link: NonNullLink<T>, reader: BufferedFileReader, expectedType?: string | string[]): Promise<GenericBlock>;
export async function readBlock<T>(link: Link<T>, reader: BufferedFileReader, expectedType?: string | string[]): Promise<GenericBlock | null>;
export async function readBlock<T>(link: Link<T> | NonNullLink<T>, reader: BufferedFileReader, expectedType?: string | string[]): Promise<GenericBlock | null> {
    const fileOffset = Number(getLink(link));
    if (fileOffset === 0) {
        return null;
    }
    const header = await readBlockHeader(link, reader, expectedType);
    
    const payload = await reader.readBytes(fileOffset + 24, Number(header.length) - 24);
    return parseBlock(header, new DataView(payload));
}
