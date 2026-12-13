import * as t from 'io-ts';

// eslint-disable-next-line @typescript-eslint/naming-convention
export const DEFAULT_VALUE = Symbol('DEFAULT_VALUE');

export type WithDefaults<T> = {
    [P in keyof T]?: T[P] | typeof DEFAULT_VALUE;
};

// Branded type for keybindings
export interface KeybindingBrand {
    readonly Keybinding: unique symbol;
}

// eslint-disable-next-line @typescript-eslint/naming-convention
export const Keybinding = t.brand(
    t.string,
    (s): s is t.Branded<string, KeybindingBrand> => typeof s === 'string',
    'Keybinding'
);

export interface Command {
    id: string;
    action: () => void;
}

export interface MouseEvent {
    clientX: number;
    clientY: number;
    offsetX: number;
    offsetY: number;
    button: number;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    preventDefault(): void;
    stopPropagation(): void;
}

export interface WheelEvent extends MouseEvent {
    deltaY: number;
    deltaX: number;
    deltaZ: number;
}

export interface MouseCaptureConfig {
    captureMouse?: boolean;
    allowMouseMoveThrough?: boolean;
    preventDefault?: boolean;
}

export interface MouseEventHandlers {
    onMouseDown?: (event: MouseEvent) => MouseCaptureConfig | void;
    onMouseUp?: (event: MouseEvent) => void;
    onMouseMove?: (event: MouseEvent) => MouseCaptureConfig | void;
    onMouseEnter?: (event: MouseEvent) => void;
    onMouseLeave?: (event: MouseEvent) => void;
    onClick?: (event: MouseEvent) => void;
    onWheel?: (event: WheelEvent) => void;
}

export enum RenderMode {
    Lines = 'lines',
    Discrete = 'discrete',
    Dots = 'dots',
    Enum = 'enum',
    ExpandedEnum = 'expanded-enum',
    Off = 'off',
}

export interface MeasureInfo {
    name: string;
    startTime: number;
    endTime: number;
}

export interface FrameInfo {
    startTime: number;
    endTime: number;
    frameTime: number;
    measures: MeasureInfo[][];
}

export interface ReadOnlyRenderProfiler {
    readonly lastFrame: FrameInfo | null;
    getFilteredFrameRenderTime(): number;
    startMeasure(name: string): void;
    endMeasure(): void;
}

export interface Row {
    readonly height: number;
    readonly signals: Signal[];
    readonly yScale: number;
    readonly yOffset: number;
    readonly selected: boolean;
    readonly mainArea: RenderObject;
    readonly labelArea: RenderObject;

    setHeight(height: number): void;
}

export interface SignalSource<S extends SignalBackend = Signal> {
    name: string[];
    signal(): Promise<S>;
}

export interface RowsChangedEvent {
    added: Row[];
    removed: Row[];
}

export interface SignalsAvailableChangedEvent {
    added: SignalSource[];
    removed: SignalSource[];
}

export interface SignalSourceManager {
    available: SignalSource[];

    changed(callback: (event: SignalsAvailableChangedEvent) => void): void;

    add(signals: SignalSource<SignalBackend>[]): void;
    remove(signals: SignalSource<SignalBackend>[]): void;
}

export type RowsChangedCallback = (event: RowsChangedEvent) => void;
export type SignalsAvailableChangedCallback = (event: SignalsAvailableChangedEvent) => void;

export interface SidebarEntryArgs {
    title: string;
    iconHtml: string;
    renderContent(): string | HTMLElement;
}

export interface SidebarEntry {
    open(): void;
}

export interface RowParameters {
    channels?: SignalBackend[];
    height?: number;
}

export interface RowInsert {
    index: number;
    row: RowParameters;
}

export interface FileOpenHandler {
    extensions: `.${string}`[];
    description: string;
    mimeType: `${string}/${string}`;
    handler: (file: File) => Promise<SignalSource<SignalBackend>[]>;
}

export interface WritableFile {
    write(data: BufferSource | Blob | string): Promise<void>;
    close(): Promise<void>;
}

export interface FileSaveHandler {
    extensions: `.${string}`[];
    description: string;
    mimeType: `${string}/${string}`;
    handler: (file: WritableFile) => Promise<void>;
}

export interface SignalMetadata {
    color: string;
    renderMode: RenderMode;
    display: 'decimal' | 'hex';
}

export interface SignalMetadataManager {
    get(signal: Signal): SignalMetadata;
    set(signal: Signal, value: WithDefaults<SignalMetadata>): void;
    displayName(signal: Signal): string[];
}

export interface RenderObjectArgs extends Partial<MouseEventHandlers> {
    zIndex?: number;
    viewport?: boolean;
    x?: PositionValue;
    y?: PositionValue;
    width?: PositionValue;
    height?: PositionValue;

    render?(context: RenderContext, bounds: RenderBounds): boolean;
    dispose?(): void;
}

export interface PluginContext {
    state: WaveformState;
    webgl: WebGlContext;
    signalMetadata: SignalMetadataManager;
    signalSources: SignalSourceManager;
    renderProfiler: ReadOnlyRenderProfiler;
    rootRenderObject: RenderObject,
    onRowsChanged(callback: RowsChangedCallback): void;
    onConfigChanged(callback: (pluginName: string, newConfig: unknown) => void): void;
    onBeforeRender(callback: () => boolean): void;
    onAfterRender(callback: () => boolean): void;
    addSidebarEntry(entry: SidebarEntryArgs): SidebarEntry;
    requestRender(): void;
    createRows(...rows: RowParameters[]): Row[];
    spliceRows(rowsToRemove: Row[], rowsToAdd: RowInsert[]): Row[];
    getRows(): Row[];
    loadConfig<A, O = A, I = unknown>(schema: t.Type<A, O, I>, defaultConfig: O): A;
    updateConfig<T>(newConfig: T): void;
    getEnvironment(): 'electron' | 'browser';
    loadFiles(...files: File[]): Promise<SignalSource[]>;
    registerFileOpenHandler(handler: FileOpenHandler): void;
    registerFileSaveHandler(handler: FileSaveHandler): void;
    registerCommand(command: Command): void;
    /**
     * The exports of a dependency, or undefined if it isn't enabled or its version isn't in the declared range.
     * Throws if `name` isn't in this plugin's dependencies.
     */
    getExports<T>(name: string): T | undefined;
    /** Called when a dependency is enabled or disabled, or its config changes */
    onDependenciesChanged(callback: () => void): void;
    /** Called when the plugin is disabled, before what it added through this context is removed */
    onDisabled(callback: () => void): void;
    /** The plugin's `.vxpkg` package, or null for a built-in plugin */
    readPackage(): Promise<Uint8Array | null>;
}

export interface RenderObject {
    zIndex: number;
    readonly children: readonly RenderObject[];
    readonly parent: RenderObject | null;
    x: PositionValue;
    y: PositionValue;
    width: PositionValue;
    height: PositionValue;
    readonly viewport?: boolean;

    addChild(args: RenderObjectArgs): RenderObject;
    removeChild(child: RenderObject): void;
}

export interface PluginMetadata {
    name: string;
    displayName?: string | undefined;
    version: string;
    description?: string | undefined;
    author?: string | undefined;
    url?: string | undefined;
    dependencies?: Record<string, string> | undefined;
}

export type PluginFunction = (context: PluginContext) => unknown;

export interface PluginModule {
    plugin: PluginFunction;
    metadata: PluginMetadata;
}

export interface WaveformState {
    offset: number,
    pxPerSecond: number,
    /** Whether the time axis shows relative seconds or absolute wall-clock dates */
    timeMode: 'relative' | 'realtime',
    /** Wall-clock origin (unix seconds, UTC) of the internal time coordinate */
    referenceWallTime: number,
    /** Signals are drawn up to this time */
    displayEndTime: number,
}

export interface TextValue {
    text: string;
    value?: number;
}

/** Columns per tile. Tile `index` at level L covers `tileColumns` columns of 2^L seconds each. */
export const tileColumns = 512;

export interface Sample {
    time: number;
    value: number;
    /** Exact value, when it cannot be represented by a `number` */
    exact?: bigint | undefined;
}

/**
 * A downsampled span of a signal, covering `tileColumns` columns.
 *
 * Each column keeps its first, min, max and last samples, plus its first null. Columns with few samples keep all
 * of them. Points are in time order, and `time`, `value`, `changes` and `exact` all have one entry per point.
 */
export interface Tile {
    time: Float64Array;
    value: Float64Array;
    /** Exact value of each point, where it cannot be represented by a `number` */
    exact?: BigInt64Array | BigUint64Array | undefined;
    /** Number of value changes between each point and the previous one */
    changes: Uint32Array;
    /** Number of raw samples the tile covers */
    samples: number;
    /** Nearest sample before the tile, or null if the tile starts at or before the first sample */
    before: Sample | null;
    /** Nearest sample after the tile, or null if the tile ends at or after the last sample */
    after: Sample | null;
}

export function tileDuration(level: number): number {
    return tileColumns * Math.pow(2, level);
}

export interface SignalBackend {
    source: SignalSource<SignalBackend>;
    renderHint: RenderMode;
    /** Optional absolute recording start, in unix seconds (UTC) */
    startTime?: number | undefined;
    /** Unit of measurement for the values */
    unit?: string | undefined;
    /** Optional value representing null/missing data */
    null?: number | undefined;
    /** Times of the first and last samples, or [Infinity, -Infinity] if there are none */
    readonly timeRange: readonly [number, number];
    /** Smallest and largest values, or [Infinity, -Infinity] if there are none */
    readonly valueRange: readonly [number, number];
    /** Whether more data may still arrive. */
    readonly live: boolean;
    tile(level: number, index: number): Tile | Promise<Tile>;
    /** Returns the form of a value to display, given the exact value */
    format?(value: number | bigint): number | bigint | string;
}

export interface CachedTile {
    tile: Tile;
    /** The time up to which the tile has every sample */
    completeUntil: number;
}

export interface Signal extends SignalBackend {
    source: SignalSource;
    /** Never fetches, and the tile may be out of date (see `completeUntil`). */
    peek(level: number, index: number): CachedTile | null;
}

export interface RenderContext {
    canvas: HTMLCanvasElement;
    render: WebGlContext;
    state: WaveformState;
    dpr: number;
    viewport: [number, number, number, number];
}
export interface WebGlContext {
    gl: WebGL2RenderingContext;
    utils: WebGLUtils;
}

export interface WebGLUtils {
    line: WebGLProgram;
    grid: WebGLProgram;

    createShader(type: 'fragment-shader' | 'vertex-shader', source: string): WebGLShader;

    createProgram(vertexShader: WebGLShader, fragmentShader: WebGLShader): WebGLProgram;

    getDefaultFont(fontWeight?: string, fontSize?: string): string;

    drawText(
        text: string,
        x: number,
        y: number,
        bounds: { width: number; height: number },
        options?: {
            font?: string;
            fillStyle?: string;
            strokeStyle?: string;
            strokeWidth?: number;
        }
    ): void;

    measureText(text: string, font?: string, padding?: number, strokeWidth?: number): {metrics: TextMetrics, renderWidth: number, renderHeight: number};
}

export interface RenderBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type PositionValue =
    { type: 'pixels'; value: number; } |
    { type: 'percentage'; value: number; };


export function px(value: number): PositionValue {
    return { type: 'pixels', value };
}

export function percent(value: number): PositionValue {
    return { type: 'percentage', value };
}

/** Seconds a signal is shifted by in real-time mode so its samples sit at their true wall-clock
 *  position relative to the shared reference. Zero in relative mode or when the signal has no
 *  start time. */
export function signalShift(signal: Signal, state: WaveformState): number {
    return state.timeMode === 'realtime' && signal.startTime != null
        ? signal.startTime - state.referenceWallTime
        : 0;
}

export function hexToRgba(hex: string, alpha: number = 1.0): [number, number, number, number] {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    return [r, g, b, alpha];
}

export function calculateBounds(object: RenderObject, parentBounds: RenderBounds): RenderBounds {
    return {
        x: parentBounds.x + resolvePositionValue(object.x, parentBounds.width),
        y: parentBounds.y + resolvePositionValue(object.y, parentBounds.height),
        width: resolvePositionValue(object.width, parentBounds.width),
        height: resolvePositionValue(object.height, parentBounds.height)
    };
}

export function getAbsoluteBounds(object: RenderObject): RenderBounds {
    if (!object.parent) {
        return {
            x: resolvePositionValue(object.x, 0),
            y: resolvePositionValue(object.y, 0),
            width: resolvePositionValue(object.width, 0),
            height: resolvePositionValue(object.height, 0),
        };
    }
    return calculateBounds(object, getAbsoluteBounds(object.parent));
}

export function resolvePositionValue(value: PositionValue, parentDimension: number): number {
    switch (value.type) {
        case 'pixels':
            return value.value;
        case 'percentage':
            return (value.value / 100) * parentDimension;
        default:
            throw new Error(`Unknown position value type: ${JSON.stringify(value)}`);
    }
}

export function formatValueForDisplay(value: number | bigint | string, displayMode: 'decimal' | 'hex'): string {
    switch (typeof value) {
        case 'string':
            return value;
        case 'bigint':
            if (displayMode === 'hex') {
                const hex = value.toString(16);
                return value < 0n ? `-0x${hex.slice(1).toUpperCase()}` : `0x${hex.toUpperCase()}`;
            } else {
                return value.toString();
            }
        case 'number':
            if (displayMode === 'hex') {
                const hex = Math.round(value).toString(16);
                return value < 0 ? `-0x${hex.slice(1).toUpperCase()}` : `0x${hex.toUpperCase()}`;
            } else if (Math.abs(value) >= 1e6 || (Math.abs(value) < 1e-3 && value !== 0)) {
                return value.toExponential(3);
            } else {
                return value.toFixed(6);
            }
    }
}
