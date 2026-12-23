import {
    ChannelType,
    isTimeChannel,
    NumberType,
    openMdfFile,
    type MdfFile,
    type MdfChannel,
    type MdfChannelGroup,
    type MdfDataGroup,
    type SerializableConversionData,
} from '@voltex-viewer/mdf-reader';
import { RenderMode } from '@voltex-viewer/plugin-api';
import { SharedBufferSequence as SharedBufferFloat64Sequence, SharedBufferBigInt64Sequence, SharedBufferBigUint64Sequence } from './sharedBufferSequence';
import type { WorkerMessage, WorkerResponse, SignalMetadata } from './workerTypes';
import { disambiguateNames, findDuplicateNameIndices, type NamingEntry } from './signalNaming';

type SharedBuffer = SharedBufferFloat64Sequence | SharedBufferBigInt64Sequence | SharedBufferBigUint64Sequence;

interface LoadedSignalData {
    mdfFile: MdfFile;
    dataGroup: MdfDataGroup;
    channelGroup: MdfChannelGroup;
    channel: MdfChannel;
    timeChannel: MdfChannel | undefined;
}

// Memory budget for loading all channels in a data group at once. Groups that exceed this are loaded signal-by-signal
// to avoid OOM on large files.
const groupLoadThresholdBytes = 100 * 1024 * 1024;

function estimateWorstCaseGroupMemoryBytes(dataGroup: MdfDataGroup): number {
    if (dataGroup.channelGroups.every(cg => cg.rowCount === 0)) {
        // If all the row counts in the group are zero then this may be an unfinalized file, and the upper bound on size
        // is very large. In this instance, just load each channel one-by-one to avoid OOM.
        return groupLoadThresholdBytes;
    }
    let total = 0;
    for (const channelGroup of dataGroup.channelGroups) {
        // All NumberTypes store as 64-bit values
        total += channelGroup.rowCount * channelGroup.channels.length * 8;
    }
    return total;
}

const signalDataMap: Map<number, LoadedSignalData> = new Map();
const channelCache = new WeakMap<MdfChannel, { buffer: SharedBuffer; loading: Promise<void> | null }>();
const pendingBatches = new Map<MdfDataGroup, { buffers: Map<MdfChannel, SharedBuffer>; loading: Promise<void> }>();
const activeProgressCallbacks = new Map<number, () => void>();
let signalId = 0;

function createSharedBuffer(numberType: NumberType, capacity?: number): SharedBuffer {
    switch (numberType) {
        case NumberType.BigInt64: return new SharedBufferBigInt64Sequence(capacity);
        case NumberType.BigUint64: return new SharedBufferBigUint64Sequence(capacity);
        default: return new SharedBufferFloat64Sequence(capacity);
    }
}

// Blocks can be small, so rate limit progress updates
const progressIntervalMs = 50;
let lastProgressAt = -Infinity;

const dispatchProgress = () => {
    const now = performance.now();
    if (now - lastProgressAt < progressIntervalMs) {
        return;
    }
    lastProgressAt = now;
    for (const cb of activeProgressCallbacks.values()) cb();
};

async function readBatch(mdfFile: MdfFile, dataGroup: MdfDataGroup, buffers: Map<MdfChannel, SharedBuffer>): Promise<void> {
    // Defer the read so concurrent loadSignal messages for the same group
    // can register their channels before the scan starts.
    await new Promise(resolve => setTimeout(resolve, 0));
    pendingBatches.delete(dataGroup);
    try {
        await mdfFile.read(Array.from(buffers, ([channel, buffer]) => ({ channel, buffer })), { onProgress: dispatchProgress });
        for (const [channel, buffer] of buffers) {
            channelCache.set(channel, { buffer, loading: null });
        }
    } catch (error) {
        for (const channel of buffers.keys()) {
            channelCache.delete(channel);
        }
        throw error;
    }
}

function startLoading({ mdfFile, dataGroup, channelGroup, channel, timeChannel }: LoadedSignalData): void {
    // For small groups load everything at once; for large groups load only the
    // requested signal and its time channel to avoid OOM.
    const loadGroup = estimateWorstCaseGroupMemoryBytes(dataGroup) < groupLoadThresholdBytes;
    const channels: MdfChannel[] = loadGroup
        ? dataGroup.channelGroups.flatMap(cg => cg.channels)
        : [channel, ...(timeChannel ? [timeChannel] : [])];

    // Allocate the full size up front, because growing a buffer needs memory for the old and new copies at once
    const capacity = loadGroup ? undefined : channelGroup.rowCount || undefined;
    // Allocate every buffer before caching any, in case there isn't enough memory
    const newBuffers = channels
        .filter(ch => !channelCache.has(ch))
        .map(ch => ({ ch, buffer: createSharedBuffer(ch.numberType, capacity) }));

    let batch = pendingBatches.get(dataGroup);
    if (!batch) {
        const buffers = new Map<MdfChannel, SharedBuffer>();
        batch = { buffers, loading: readBatch(mdfFile, dataGroup, buffers) };
        pendingBatches.set(dataGroup, batch);
    }
    for (const { ch, buffer } of newBuffers) {
        batch.buffers.set(ch, buffer);
        channelCache.set(ch, { buffer, loading: batch.loading });
    }
}

function getOrLoadBuffers(signal: LoadedSignalData): { values: SharedBuffer; time: SharedBuffer | undefined; loading: Promise<unknown> | null } {
    const { channel, timeChannel } = signal;
    if (!channelCache.has(channel) || (timeChannel && !channelCache.has(timeChannel))) {
        startLoading(signal);
    }
    const values = channelCache.get(channel)!;
    const time = timeChannel && channelCache.get(timeChannel)!;
    return {
        values: values.buffer,
        time: time?.buffer,
        loading: values.loading || time?.loading ? Promise.all([values.loading, time?.loading]) : null,
    };
}

self.addEventListener('message', async (event: MessageEvent<WorkerMessage>) => {
    const message = event.data;

    if (message.type === 'loadFile') {
        try {
            const start = performance.now();
            const mdfFile = await openMdfFile(message.file, {
                onProgress: (signalCount: number) => {
                    self.postMessage({ type: 'fileLoadingProgress', channelCount: signalCount } as WorkerResponse);
                },
            });

            const collected: {
                dataGroup: MdfDataGroup;
                channelGroup: MdfChannelGroup;
                channel: MdfChannel;
                timeChannel: MdfChannel | undefined;
                dgIndex: number;
                cgIndex: number;
            }[] = [];

            const dataGroups = mdfFile.getGroups();
            for (let dgIndex = 0; dgIndex < dataGroups.length; dgIndex++) {
                const dataGroup = dataGroups[dgIndex];
                for (let cgIndex = 0; cgIndex < dataGroup.channelGroups.length; cgIndex++) {
                    const channelGroup = dataGroup.channelGroups[cgIndex];
                    const timeChannel = channelGroup.channels.find(c => isTimeChannel(c.channelType));
                    for (const channel of channelGroup.channels) {
                        if (channel.channelType !== ChannelType.Signal) continue;
                        collected.push({ dataGroup, channelGroup, channel, timeChannel, dgIndex, cgIndex });
                    }
                }
            }

            const namingEntries: NamingEntry[] = collected.map(c => ({
                name: c.channel.name,
                channelSource: null,
                groupSource: null,
                groupName: c.channelGroup.name,
                dgIndex: c.dgIndex,
                cgIndex: c.cgIndex,
            }));

            const duplicates = findDuplicateNameIndices(namingEntries.map(e => e.name));
            let lastProgressUpdate = 0;
            for (const index of duplicates) {
                const { channel, channelGroup } = collected[index];
                namingEntries[index].channelSource = await channel.getSource();
                namingEntries[index].groupSource = await channelGroup.getSource();

                const now = performance.now();
                if (now - lastProgressUpdate > 100) {
                    self.postMessage({ type: 'fileLoadingProgress', channelCount: collected.length } as WorkerResponse);
                    lastProgressUpdate = now;
                }
            }

            const namePaths = disambiguateNames(namingEntries);

            const signals: SignalMetadata[] = collected.map((c, i) => {
                signalDataMap.set(signalId, {
                    mdfFile,
                    dataGroup: c.dataGroup,
                    channelGroup: c.channelGroup,
                    channel: c.channel,
                    timeChannel: c.timeChannel,
                });

                return {
                    name: [mdfFile.filename, ...namePaths[i]],
                    signalId: signalId++,
                    timeSequenceType: c.timeChannel?.numberType ?? NumberType.Float64,
                    valuesSequenceType: c.channel.numberType,
                };
            });

            const duration = performance.now() - start;
            console.log(`Loaded ${signals.length} signal sources from ${message.file.name} in ${duration.toFixed(1)} ms`);

            const response: WorkerResponse = {
                type: 'fileLoaded',
                signals,
                fileName: message.file.name,
                startTime: mdfFile.startTime,
            };

            self.postMessage(response);
        } catch (error) {
            console.error(error);
            const response: WorkerResponse = {
                type: 'error',
                error: error instanceof Error ? error.message : String(error),
            };
            self.postMessage(response);
        }
    } else if (message.type === 'loadSignal') {
        try {
            const start = performance.now();
            const signalData = signalDataMap.get(message.signalId);
            if (!signalData) {
                throw new Error(`Signal ${message.signalId} not found`);
            }

            const { mdfFile, channel, timeChannel } = signalData;

            const [valuesConversion, timeConversion, timeUnit, valueUnit] = await Promise.all([
                channel.getConversion(),
                timeChannel?.getConversion() ?? Promise.resolve({ conversion: null, textValues: [], unit: null } as SerializableConversionData),
                timeChannel?.getUnit() ?? Promise.resolve(null),
                channel.getUnit(),
            ]);

            const cacheHit = channelCache.has(channel);
            const { values, time, loading } = getOrLoadBuffers(signalData);
            const sampleCount = () => Math.min(time?.length() ?? values.length(), values.length());

            let sentTimeBuffer = time?.getBuffer();
            let sentValuesBuffer = values.getBuffer();
            let sentLength = sampleCount();
            const startResponse: WorkerResponse = {
                type: 'signalLoadingStarted',
                signalId: message.signalId,
                timeBuffer: sentTimeBuffer ?? new SharedArrayBuffer(0),
                valuesBuffer: sentValuesBuffer,
                length: sentLength,
                timeConversion,
                valuesConversion,
                timeUnit,
                valueUnit,
                renderMode: (valuesConversion?.textValues.length ?? 0) >= 2 ? RenderMode.Enum : RenderMode.Lines,
            };
            self.postMessage(startResponse);

            const postSamples = (type: 'signalLoadingProgress' | 'signalLoadingComplete') => {
                const timeBuffer = time?.getBuffer();
                const valuesBuffer = values.getBuffer();
                const response: WorkerResponse = {
                    type,
                    signalId: message.signalId,
                    ...(timeBuffer && timeBuffer !== sentTimeBuffer && { timeBuffer }),
                    ...(valuesBuffer !== sentValuesBuffer && { valuesBuffer }),
                    length: sampleCount(),
                };
                sentTimeBuffer = timeBuffer;
                sentValuesBuffer = valuesBuffer;
                sentLength = response.length;
                self.postMessage(response);
            };

            if (loading) {
                activeProgressCallbacks.set(message.signalId, () => {
                    if (sampleCount() !== sentLength) {
                        postSamples('signalLoadingProgress');
                    }
                });
                try {
                    await loading;
                } finally {
                    activeProgressCallbacks.delete(message.signalId);
                }
            }

            const duration = performance.now() - start;
            console.log(`Loaded signal "${channel.name}" from ${mdfFile.filename}: ${values.length().toLocaleString()} samples, ${duration.toFixed(1)} ms${cacheHit ? ' (cached)' : ''}`);
            postSamples('signalLoadingComplete');
        } catch (error) {
            const response: WorkerResponse = {
                type: 'error',
                error: error instanceof Error ? error.message : String(error),
            };
            self.postMessage(response);
        }
    } else if (message.type === 'unloadSignals') {
        for (const signalId of message.signalIds) {
            signalDataMap.delete(signalId);
        }
    }
});
