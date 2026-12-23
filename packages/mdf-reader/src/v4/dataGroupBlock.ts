import { Link, getLink, readBlock, readBlockHeader, MaybeLinked, GenericBlock, isNonNullLink, NonNullLink } from './common';
import { DataTableBlock, readDataTableBlock, resolveDataTableOffset } from './dataTableBlock';
import { DataListBlock, iterateDataListBlocks, resolveDataListOffset } from './dataListBlock';
import { ChannelGroupBlock, resolveChannelGroupOffset } from './channelGroupBlock';
import { SerializeContext, type SerializeWriteFunction } from './serializer';
import { BufferedFileReader } from '../bufferedFileReader';
import { deserializeHeaderListBlock, HeaderListBlock, resolveHeaderListOffset } from './headerListBlock';

export interface DataGroupBlock<TMode extends 'linked' | 'instanced' = 'linked'> {
    dataGroupNext: MaybeLinked<DataGroupBlock<TMode> | null, TMode>;
    channelGroupFirst: MaybeLinked<ChannelGroupBlock<TMode> | null, TMode>;
    data: MaybeLinked<DataTableBlock | DataListBlock<TMode> | HeaderListBlock<TMode> | null, TMode>;
    comment: MaybeLinked<unknown, TMode>;
    recordIdSize: number;
}

export function deserializeDataGroupBlock(block: GenericBlock): DataGroupBlock<'linked'> {
    const view = block.buffer;
    return {
        dataGroupNext: block.links[0] as Link<DataGroupBlock>,
        channelGroupFirst: block.links[1] as Link<ChannelGroupBlock>,
        data: block.links[2] as Link<DataTableBlock | DataListBlock>,
        comment: block.links[3] as Link<unknown>,
        recordIdSize: view.getUint8(0)
    };
}

const dataGroupBlockLength = 40;

export async function serializeDataGroupBlock(write: SerializeWriteFunction, context: SerializeContext, dataGroup: DataGroupBlock<'instanced'>): Promise<void> {
    await write({
        size: dataGroupBlockLength,
        fill: (view: DataView<ArrayBuffer>) => {
            view.setBigUint64(0, context.get(dataGroup.dataGroupNext), true);
            view.setBigUint64(8, context.get(dataGroup.channelGroupFirst), true);
            view.setBigUint64(16, context.get(dataGroup.data), true);
            view.setBigUint64(24, context.get(dataGroup.comment), true);
            view.setUint8(32, dataGroup.recordIdSize);
        },
    });
}

export function resolveDataGroupOffset(context: SerializeContext, block: DataGroupBlock<'instanced'> | null) {
    return context.resolve(
        block,
        {
            type: "##DG",
            length: BigInt(dataGroupBlockLength),
            linkCount: 4n,
        },
        serializeDataGroupBlock,
        block => {
            resolveChannelGroupOffset(context, block.channelGroupFirst);
            resolveDataGroupOffset(context, block.dataGroupNext);
            if (block.data !== null) {
                if ('dataListNext' in block.data) {
                    resolveDataListOffset(context, block.data);
                } else if ('dataList' in block.data) {
                    resolveHeaderListOffset(context, block.data);
                } else {
                    resolveDataTableOffset(context, block.data);
                }
            }
        });
}

// Uncompressed blocks can be as large as the file, so they are read in parts
const maxPartSize = 4 * 1024 * 1024;

async function* readDataParts(link: Link<DataTableBlock>, reader: BufferedFileReader): AsyncIterableIterator<DataView<ArrayBuffer>> {
    if (!isNonNullLink(link)) {
        return;
    }
    const header = await readBlockHeader(link, reader, ["##DT", "##DZ"]);
    if (header.type === "##DZ") {
        yield (await readDataTableBlock(link, reader)).data;
        return;
    }
    const start = Number(getLink(link)) + 24;
    const end = Math.min(start + Number(header.length) - 24, reader.file.size);
    for (let offset = start; offset < end; offset += maxPartSize) {
        yield new DataView(await reader.readBytes(offset, Math.min(maxPartSize, end - offset)));
    }
}

export async function getDataBlocks(dataGroup: DataGroupBlock, reader: BufferedFileReader): Promise<AsyncIterableIterator<DataView<ArrayBuffer>>> {
    return (async function* () {
        let link = dataGroup.data as Link<unknown>;
        if (!isNonNullLink(link)) {
            return;
        }
        let { type } = await readBlockHeader(link, reader, ["##DT", "##DZ", "##DL", "##HL"]);
        if (type === "##HL") {
            link = deserializeHeaderListBlock(await readBlock(link as NonNullLink<unknown>, reader)).dataList;
            if (!isNonNullLink(link)) {
                return;
            }
            ({ type } = await readBlockHeader(link, reader, ["##DT", "##DZ", "##DL"]));
        }
        if (type === "##DL") {
            for await (const list of iterateDataListBlocks(link as Link<DataListBlock>, reader)) {
                for (const item of list.data) {
                    yield* readDataParts(item, reader);
                }
            }
        } else {
            yield* readDataParts(link as Link<DataTableBlock>, reader);
        }
    })();
}

export async function readDataGroupBlock(link: NonNullLink<DataGroupBlock>, reader: BufferedFileReader): Promise<DataGroupBlock<'linked'>>;
export async function readDataGroupBlock(link: Link<DataGroupBlock>, reader: BufferedFileReader): Promise<DataGroupBlock<'linked'> | null>;
export async function readDataGroupBlock(link: Link<DataGroupBlock>, reader: BufferedFileReader): Promise<DataGroupBlock<'linked'> | null> {
    const block = await readBlock(link, reader, "##DG");
    return block === null ? null : deserializeDataGroupBlock(block);
}

export async function* iterateDataGroupBlocks(startLink: Link<DataGroupBlock>, reader: BufferedFileReader): AsyncIterableIterator<DataGroupBlock<'linked'>> {
    let currentLink = startLink;
    
    while (isNonNullLink(currentLink)) {
        const dataGroup = await readDataGroupBlock(currentLink, reader);
        yield dataGroup;
        currentLink = dataGroup.dataGroupNext;
    }
}
