import { hexToRgba, RenderMode, Row, type RenderContext, type RenderBounds, type RenderObject, type Signal, type WaveformState, SignalMetadata, formatValueForDisplay, signalShift } from "@voltex-viewer/plugin-api";
import { TypedVAO } from '@voltex-viewer/signal-utils';
import { pointBytes, type BufferData } from './drawBuffers';
import { WaveformConfig } from './waveformConfig';
import { WaveformShaders, SharedUniforms, InstancedLineAttributes, BevelJoinAttributes, DotAttributes, BlockAttributes } from './waveformShaders';
import {
    type ExpandedSegment,
    type ExpandedEnumResources,
    ExpandedEnumController,
    borderWidth,
} from './expandedEnum';

type LineVAO = TypedVAO<InstancedLineAttributes>;
type BevelVAO = TypedVAO<BevelJoinAttributes>;
type DotVAO = TypedVAO<DotAttributes>;
type BlockVAO = TypedVAO<BlockAttributes>;

export class WaveformRenderObject {
    private lineVAO: LineVAO | null = null;
    private bevelVAO: BevelVAO | null = null;
    private dotVAO: DotVAO | null = null;
    private blockVAO: BlockVAO | null = null;
    private enumVAO: LineVAO | null = null;

    private expandedController: ExpandedEnumController | null = null;

    constructor(
        parent: RenderObject,
        private gl: WebGL2RenderingContext,
        private config: WaveformConfig,
        private bufferData: BufferData,
        private sharedInstanceGeometryBuffer: WebGLBuffer,
        private sharedBevelJoinGeometryBuffer: WebGLBuffer,
        private metadata: SignalMetadata,
        private waveformPrograms: WaveformShaders,
        private signal: Signal,
        private row: Row,
        private expandedResources: ExpandedEnumResources | null,
        zIndex: number = 0,
    ) {
        parent.addChild({
            zIndex: zIndex,
            render: (context, bounds) => clipToDisplayEnd(context, () => this.render(context, bounds)),
            dispose: () => {
                this.lineVAO?.delete();
                this.bevelVAO?.delete();
                this.dotVAO?.delete();
                this.blockVAO?.delete();
                this.enumVAO?.delete();
                this.expandedController?.dispose();
            },
        });
        // Separate child for expanded text to render above highlights
        parent.addChild({
            zIndex: 100,
            render: (context, bounds) => clipToDisplayEnd(context, () => this.renderExpandedTextPass(context, bounds)),
        });
    }

    // Pixel offset with the per-signal shift folded in, so the existing
    // `time * pxPerSecond - offset` mapping draws the signal at its real-time position.
    private effectiveOffset(state: WaveformState): number {
        return state.offset - signalShift(this.signal, state) * state.pxPerSecond;
    }

    get expandedModeProgress(): number {
        return this.expandedController?.progress ?? 0;
    }

    set expandedModeProgress(value: number) {
        if (this.expandedController) {
            this.expandedController.targetProgress = value;
        }
    }

    getExpandedSegmentForTime(time: number, state: WaveformState): ExpandedSegment | null {
        if (this.metadata.renderMode !== RenderMode.ExpandedEnum || !this.expandedController) return null;
        return this.expandedController.getSegmentForTime(time, state.pxPerSecond, this.effectiveOffset(state));
    }

    /** The time under a position, in the signal's own time. */
    getTimeForPosition(screenX: number, screenY: number, boundsHeight: number, state: WaveformState): number {
        const offset = this.effectiveOffset(state);
        if (this.metadata.renderMode === RenderMode.ExpandedEnum && this.expandedController && this.expandedController.segments.length > 0) {
            return this.expandedController.getTimeForPosition(screenX, screenY, boundsHeight, state.pxPerSecond, offset);
        }
        return (offset + screenX) / state.pxPerSecond;
    }

    render(context: RenderContext, bounds: RenderBounds): boolean {
        const { render, state } = context;
        const { gl } = render;

        const renderMode = this.metadata.renderMode;

        // Clear expanded state when not in expanded mode
        if (renderMode !== RenderMode.ExpandedEnum && this.expandedController) {
            this.expandedController.reset();
        }

        const data = this.bufferData;
        const uniforms = {
            ...this.sharedUniforms(state, bounds),
            u_yScale: this.row.yScale,
            u_yOffset: this.row.yOffset,
        };

        if (renderMode === RenderMode.Lines || renderMode === RenderMode.Discrete) {
            const prog = this.waveformPrograms.instancedLine;
            this.lineVAO ??= prog.createVAO({
                position: { buffer: this.sharedInstanceGeometryBuffer, size: 2 },
                pointA: this.pointAttribute(0),
                pointB: this.pointAttribute(1),
            });
            prog.bind({
                ...uniforms,
                u_width: this.config.lineWidth,
                u_discrete: renderMode === RenderMode.Discrete,
            }, this.lineVAO);
            const instanceCount = data.pointCount - 1;
            if (instanceCount > 0) {
                gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, instanceCount);
            }
            prog.unbind();

            if (renderMode === RenderMode.Lines) {
                const bevelProg = this.waveformPrograms.bevelJoin;
                this.bevelVAO ??= bevelProg.createVAO({
                    position: { buffer: this.sharedBevelJoinGeometryBuffer, size: 2 },
                    pointA: this.pointAttribute(0),
                    pointB: this.pointAttribute(1),
                    pointC: this.pointAttribute(2),
                });
                bevelProg.bind({
                    ...uniforms,
                    u_width: this.config.lineWidth,
                }, this.bevelVAO);
                const bevelInstanceCount = data.pointCount - 2;
                if (bevelInstanceCount > 0) {
                    gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, bevelInstanceCount);
                }
                bevelProg.unbind();
            }

            if (data.blockCount > 0) {
                const blockProg = this.waveformPrograms.block;
                this.blockVAO ??= blockProg.createVAO({
                    position: { buffer: this.sharedInstanceGeometryBuffer, size: 2 },
                    block: { buffer: data.blocks, size: 4, stride: 16, offset: 0, divisor: 1 },
                });
                blockProg.bind({
                    ...uniforms,
                    u_width: this.config.lineWidth,
                }, this.blockVAO);
                gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, data.blockCount);
                blockProg.unbind();
            }
        } else if (renderMode === RenderMode.Dots) {
            const prog = this.waveformPrograms.dot;
            this.dotVAO ??= prog.createVAO({
                point: { buffer: data.points, size: 2, stride: pointBytes, offset: 0 },
            });
            prog.bind({
                ...uniforms,
                u_width: this.config.dotSize * context.dpr,
            }, this.dotVAO);
            gl.drawArrays(gl.POINTS, 0, data.pointCount);
            prog.unbind();
        } else if (renderMode === RenderMode.Enum) {
            this.renderEnumRects(context, bounds);
        } else if (renderMode === RenderMode.ExpandedEnum) {
            return this.renderExpandedEnum(context, bounds);
        }
        return false;
    }

    private sharedUniforms(state: WaveformState, bounds: RenderBounds): SharedUniforms {
        return {
            u_bounds: [bounds.width, bounds.height],
            u_baseOffset: this.bufferData.base - this.effectiveOffset(state) / state.pxPerSecond,
            u_pxPerSecond: state.pxPerSecond,
            u_color: hexToRgba(this.metadata.color),
            u_nullValue: this.signal.null ?? 0,
            u_hasNullValue: this.signal.null !== undefined,
        };
    }

    private pointAttribute(shift: number): InstancedLineAttributes['pointA'] {
        return { buffer: this.bufferData.points, size: 2, stride: pointBytes, offset: shift * pointBytes, divisor: 1 };
    }

    private renderEnumText(
        context: RenderContext,
        bounds: RenderBounds,
    ): void {
        const { render, state } = context;
        const { utils } = render;

        const enumOffset = this.effectiveOffset(state);
        const startTime = enumOffset / state.pxPerSecond;
        const endTime = (enumOffset + bounds.width) / state.pxPerSecond;

        const padding = 5;
        const ellipsisWidth = utils.measureText('...').renderWidth;
        const minRenderableWidth = padding * 2 + ellipsisWidth;
        const baselineMetrics = utils.measureText('Ag');
        const y = (bounds.height - baselineMetrics.renderHeight) / 2;

        const enumRuns = this.bufferData.runs;
        if (!enumRuns || enumRuns.count === 0) return;

        const [visStart, visEnd] = enumRuns.visibleRange(startTime, endTime);

        // Collect renderable runs
        type RunEntry = { runIdx: number; pxWidth: number; startX: number; endX: number };
        const runs: RunEntry[] = [];
        for (let r = visStart; r <= visEnd; r++) {
            const startX = enumRuns.start(r) * state.pxPerSecond - enumOffset;
            const endX = enumRuns.end(r) * state.pxPerSecond - enumOffset;
            const pxWidth = endX - startX;
            if (pxWidth >= minRenderableWidth) {
                runs.push({ runIdx: r, pxWidth, startX, endX });
            }
        }

        runs.sort((a, b) => b.pxWidth - a.pxWidth);

        for (const run of runs) {
            const value = enumRuns.exact(run.runIdx) ?? enumRuns.value(run.runIdx);
            const enumText = formatValueForDisplay(this.signal.format ? this.signal.format(value) : value, this.metadata.display);
            if (enumText === "null") continue;

            const textX = Math.max(padding, run.startX + padding);
            const availableWidth = Math.max(0, run.endX - textX - padding);
            if (availableWidth <= 0) continue;

            drawTruncatedText(utils, enumText, textX, y, availableWidth, ellipsisWidth, bounds);
        }
    }

    private renderEnumRects(context: RenderContext, bounds: RenderBounds): void {
        const { render, state } = context;
        const { gl } = render;
        const data = this.bufferData;

        const prog = this.waveformPrograms.enumLine;
        this.enumVAO ??= prog.createVAO({
            position: { buffer: this.sharedInstanceGeometryBuffer, size: 2 },
            pointA: this.pointAttribute(0),
            pointB: this.pointAttribute(1),
        });
        const rectCount = data.pointCount - 1;
        prog.bind({
            ...this.sharedUniforms(state, bounds),
            u_borderWidth: borderWidth,
        }, this.enumVAO);
        if (rectCount > 0) {
            gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, rectCount);
        }
        prog.unbind();
    }

    private renderExpandedEnum(context: RenderContext, bounds: RenderBounds): boolean {
        // First render normal enum as background (fast, covers entire signal)
        this.renderEnumRects(context, bounds);

        // Create controller lazily when needed
        if (!this.expandedController && this.expandedResources && this.bufferData.runs) {
            this.expandedController = new ExpandedEnumController(
                this.gl,
                this.signal,
                this.bufferData.runs,
                this.config,
                this.waveformPrograms,
                this.expandedResources
            );
        }

        if (!this.expandedController) return false;

        const { needsRedraw } = this.expandedController.update(context, bounds);
        this.expandedController.renderGeometry(context, bounds, this.metadata);

        return needsRedraw;
    }

    private renderExpandedTextPass(context: RenderContext, bounds: RenderBounds): boolean {
        if (this.metadata.renderMode === RenderMode.Enum) {
            this.renderEnumText(context, bounds);
        } else if (this.metadata.renderMode === RenderMode.ExpandedEnum && this.expandedController) {
            this.expandedController.renderText(context, bounds, this.metadata);
        }
        return false;
    }
}

function clipToDisplayEnd(context: RenderContext, draw: () => boolean): boolean {
    const { state, viewport, dpr } = context;
    const { gl } = context.render;
    const endX = (state.displayEndTime * state.pxPerSecond - state.offset) * dpr;
    if (endX >= viewport[2]) return draw();
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(viewport[0], viewport[1], Math.max(0, Math.ceil(endX)), viewport[3]);
    const result = draw();
    gl.disable(gl.SCISSOR_TEST);
    return result;
}

export function drawTruncatedText(
    utils: RenderContext['render']['utils'],
    enumText: string,
    textX: number,
    y: number,
    availableWidth: number,
    ellipsisWidth: number,
    bounds: RenderBounds,
): void {
    const textMetrics = utils.measureText(enumText);
    const textWidth = textMetrics.renderWidth;

    let displayText = enumText;
    if (textWidth > availableWidth) {
        const availableForText = availableWidth - ellipsisWidth;
        if (availableForText <= 0) return;

        const avgCharWidth = textWidth / enumText.length;
        const estimatedLength = Math.floor(availableForText / avgCharWidth);

        let left = Math.max(1, estimatedLength - 5);
        let right = Math.min(enumText.length - 1, estimatedLength + 5);
        let bestLength = 0;

        while (left <= right) {
            const mid = Math.floor((left + right) / 2);
            const truncatedWidth = utils.measureText(enumText.substring(0, mid)).renderWidth;
            if (truncatedWidth <= availableForText) {
                bestLength = mid;
                left = mid + 1;
            } else {
                right = mid - 1;
            }
        }

        if (bestLength === 0) return;
        displayText = enumText.substring(0, bestLength) + '...';
    }

    utils.drawText(
        displayText,
        textX,
        y,
        { width: bounds.width, height: bounds.height },
        {
            fillStyle: '#ffffff',
            strokeStyle: '#000000',
            strokeWidth: 2
        }
    );
}
