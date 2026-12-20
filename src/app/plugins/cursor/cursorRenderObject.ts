import {
    type PluginContext,
    type RenderContext,
    type RenderBounds,
    type RenderObject,
    type Row,
    signalShift
} from '@voltex-viewer/plugin-api';
import { geometry, Shape, type NeighbourCache } from '@voltex-viewer/signal-utils';

const alpha = 0.8;

export class CursorRenderObject {
    // When true, the sidebar shows this cursor's values as deltas from the previous cursor
    deltaMode = false;
    private position: number | null = null;
    private renderObjects: RenderObject[] = [];
    private line: Shape | null = null;
    private rect: Shape | null = null;
    private markerRect: { y: number; width: number; height: number } | null = null;
    private markerHovered = false;

    constructor(
        private context: PluginContext,
        private cursorNumber: number,
        private color: string,
        private neighbours: NeighbourCache,
        initialTime: number | null,
        hoveredRow?: Row
    ) {
        if (initialTime !== null) {
            this.position = this.snapToNearestPoint(initialTime, hoveredRow);
        }
    }

    updatePosition(time: number, hoveredRow?: Row): void {
        const snappedTime = this.snapToNearestPoint(time, hoveredRow);
        if (snappedTime !== null) {
            this.position = snappedTime;
        }
    }

    getPosition(): number | null {
        return this.position;
    }

    setPosition(time: number | null): void {
        this.position = time;
    }

    hitTestMarker(x: number, y: number): boolean {
        if (this.markerRect === null) return false;
        return this.hitTestMarkerX(x) &&
            y >= this.markerRect.y &&
            y <= this.markerRect.y + this.markerRect.height;
    }

    hitTestMarkerX(x: number): boolean {
        if (this.position === null || this.markerRect === null) return false;
        return Math.abs(x - this.timeToScreenX(this.position)) <= this.markerRect.width / 2;
    }

    setMarkerHovered(hovered: boolean): void {
        this.markerHovered = hovered;
    }

    getCursorNumber(): number {
        return this.cursorNumber;
    }

    getColor(): string {
        return this.color;
    }

    cleanup(): void {
        for (const renderObject of this.renderObjects) {
            if (renderObject.parent) {
                renderObject.parent.removeChild(renderObject);
            }
        }
        this.renderObjects = [];

        this.line?.delete();
        this.rect?.delete();
    }

    addRowRenderObjects(rows: Row[]): void {
        for (const row of rows) {
            if (row.signals.length > 0) {
                this.renderObjects.push(row.mainArea.addChild({
                    zIndex: 1000,
                    render: this.render.bind(this),
                }));
            } else {
                this.renderObjects.push(row.mainArea.addChild({
                    zIndex: 1000,
                    render: this.renderTimeAxis.bind(this),
                }));
            }
        }
    }

    private timeToScreenX(time: number): number {
        const { state } = this.context;
        return time * state.pxPerSecond - state.offset;
    }

    private snapToNearestPoint(time: number, hoveredRow?: Row): number | null {
        // If no row is hovered, don't snap
        if (!hoveredRow) {
            return time;
        }

        const snapDistancePx = 10;
        const { state } = this.context;
        const snapDistanceTime = snapDistancePx / state.pxPerSecond;

        let nearestTime: number | null = null;
        let nearestDistance = snapDistanceTime;

        // Only snap to signals in the hovered row
        for (const signal of hoveredRow.signals) {
            const shift = signalShift(signal, this.context.state);
            // The nearest sample is one of the two either side
            const around = this.neighbours.neighboursAt(signal, time - shift);
            for (const point of [around?.floor, around?.next]) {
                if (!point) continue;
                const pointTime = point.time + shift;
                const distance = Math.abs(pointTime - time);

                if (distance < nearestDistance) {
                    nearestDistance = distance;
                    nearestTime = pointTime;
                }
            }
        }

        return nearestTime !== null ? nearestTime : time;
    }

    private render(renderContext: RenderContext, bounds: RenderBounds): boolean {
        if (this.position === null) return false;
        
        const { render } = renderContext;
        const { gl } = render;
        const x = Math.round(this.timeToScreenX(this.position));
        
        if (x < 0 || x > bounds.width) return false;

        this.drawLine(gl, x, 0, bounds);

        return false;
    }

    private renderTimeAxis(renderContext: RenderContext, bounds: RenderBounds): boolean {
        if (this.position === null) return false;
        
        const { render } = renderContext;
        const { gl, utils } = render;
        const x = Math.round(this.timeToScreenX(this.position));
        
        if (x < -20 || x > bounds.width) return false;

        // Calculate blob dimensions first to know where to stop the line
        const label = `${this.cursorNumber}`;
        const { renderWidth: textWidth, renderHeight: textHeight } = utils.measureText(label);
        const padding = 4;
        const blobWidth = textWidth + padding * 2;
        const blobHeight = textHeight + padding * 2;
        const blobX = x - blobWidth / 2;
        const blobY = 2;
        const lineStartY = blobY + blobHeight;
        this.markerRect = { y: blobY, width: blobWidth, height: blobHeight };

        // Draw line from bottom of blob to bottom of bounds
        this.drawLine(gl, x, lineStartY, bounds);

        // Draw background blob with rounded corners, lightened while hovered
        let rgb = this.hexToRgb(this.color);
        if (this.markerHovered) {
            rgb = [
                rgb[0] + (1 - rgb[0]) * 0.4,
                rgb[1] + (1 - rgb[1]) * 0.4,
                rgb[2] + (1 - rgb[2]) * 0.4,
            ];
        }
        this.drawRoundedRect(gl, blobX, blobY, blobWidth, blobHeight, 6, [...rgb, alpha], bounds);
        
        // Draw text with contrasting color
        const contrastColor = this.getContrastColor(this.color);
        utils.drawText(label, blobX + padding, blobY + padding, bounds, {
            fillStyle: contrastColor
        });

        return false;
    }

    private drawLine(gl: WebGL2RenderingContext, x: number, top: number, bounds: RenderBounds): void {
        const line = this.line ??= new Shape(gl);
        line.upload({ layout: 'lines', points: [x, top, x, bounds.height] });
        line.draw(bounds, { color: [...this.hexToRgb(this.color), alpha] });
    }

    private drawRoundedRect(
        gl: WebGL2RenderingContext,
        x: number,
        y: number,
        width: number,
        height: number,
        radius: number,
        rgb: [number, number, number, number],
        bounds: RenderBounds
    ): void {
        if (this.rect === null) {
            this.rect = new Shape(gl);
            this.rect.upload(geometry.roundedRect(0, 0, width, height, { radius }));
        }

        this.rect.draw(bounds, { color: rgb, offset: [x, y] });
    }

    private hexToRgb(hex: string): [number, number, number] {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        return result
            ? [
                parseInt(result[1], 16) / 255,
                parseInt(result[2], 16) / 255,
                parseInt(result[3], 16) / 255,
            ]
            : [1, 1, 1];
    }

    private getContrastColor(hex: string): string {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        if (!result) return '#000000';
        
        const r = parseInt(result[1], 16);
        const g = parseInt(result[2], 16);
        const b = parseInt(result[3], 16);
        
        // Calculate relative luminance
        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        
        // Return black for light colors, white for dark colors
        return luminance > 0.5 ? '#000000' : '#FFFFFF';
    }
}
