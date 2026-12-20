import { nameSeparator } from '../../displayNames';
import { hexToRgba, type RenderBounds, type Signal, type SignalMetadataManager, type RenderContext, type RenderObject, type Row } from "@voltex-viewer/plugin-api";
import { geometry, Shape } from "@voltex-viewer/signal-utils";
import { WaveformConfig } from './waveformConfig';
import { WaveformRowHoverOverlayRenderObject } from './waveformRowHoverOverlayRenderObject';

export interface SignalTooltipData {
    signal: Signal;
    time: number;
    value: number;
    display: string;
    color: string;
    units: string;
}

export interface TooltipData {
    visible: boolean;
    x: number;
    y: number;
    signals: SignalTooltipData[];
    yScale: number;
}

export class WaveformTooltipRenderObject {
    private shape: Shape | null = null;

    constructor(
        parent: RenderObject,
        private config: WaveformConfig,
        private waveformOverlays: Map<Row, WaveformRowHoverOverlayRenderObject>,
        private signalMetadata: SignalMetadataManager,
        zIndex: number = 10000) { // Very high z-index to appear on top
        parent.addChild({
            zIndex: zIndex,
            render: this.render.bind(this),
            dispose: () => this.shape?.delete(),
        })
    }

    private formatValue(signalData: SignalTooltipData, yScale: number): string {
        try {
            const { signal, value, time, color, display, units } = signalData;
            const name = signal.source.name;
            const displayName = this.signalMetadata.displayName(signal).join(nameSeparator);

            const formatFunction = new Function(
                'value', 'time', 'name', 'color', 'dataIndex', 'yScale', 'display', 'units', 'displayName',
                `return ${this.config.formatTooltip}`);
            // Samples have no index now they come from tiles, but formats written for it still run
            return String(formatFunction(value, time, name, color, undefined, yScale, display, units, displayName));
        } catch (error) {
            console.warn('Error in custom tooltip formatter:', error);
            return "Error";
        }
    }

    render(context: RenderContext, bounds: RenderBounds): boolean {
        const tooltipDatas = Array.from(this.waveformOverlays.values().map(overlay => overlay.tooltipData).filter(data => data !== null));
        if (tooltipDatas.length === 0) {
            return false;
        }
        const tooltipData = tooltipDatas[0];

        const { render } = context;
        const { utils, gl } = render;

        const padding = 6;
        const lineHeight = utils.measureText('0123456789.').renderHeight + padding;
        const colorIndicatorSize = 8;
        const colorIndicatorPadding = 4;
        
        // Build lines of text with color information
        const lines: Array<{ text: string; color: string }> = [];
        
        for (const signal of tooltipData.signals) {
            lines.push({
                text: this.formatValue(signal, tooltipData.yScale),
                color: signal.color
            });
        }

        // Calculate tooltip dimensions
        const maxTextWidth = Math.max(...lines.map(line => utils.measureText(line.text).renderWidth));
        const tooltipWidth = maxTextWidth + colorIndicatorSize + colorIndicatorPadding + padding * 2;
        const tooltipHeight = lines.length * lineHeight + padding * 2;

        // Calculate tooltip position (offset from cursor to avoid blocking view)
        const tooltipX = Math.min(tooltipData.x + 15, bounds.width - tooltipWidth);
        const tooltipY = Math.max(tooltipData.y - 10, 20);

        // Draw background rectangle
        this.drawTooltipBackground(gl,
            tooltipX - padding,
            tooltipY - padding,
            tooltipWidth,
            tooltipHeight,
            bounds
        );

        // Draw text lines with color indicators
        lines.forEach((line, index) => {
            const y = tooltipY + index * lineHeight;
            
            // Draw color indicator (small filled circle)
            this.drawColorIndicator(gl, tooltipX, y + colorIndicatorSize / 2, colorIndicatorSize, line.color, bounds);
            
            // Draw text
            utils.drawText(
                line.text,
                tooltipX + colorIndicatorSize + colorIndicatorPadding,
                y,
                { width: bounds.width, height: bounds.height },
                {
                    fillStyle: '#ffffff'
                }
            );
        });

        return false;
    }

    private drawColorIndicator(
        gl: WebGL2RenderingContext,
        x: number,
        y: number,
        size: number,
        color: string,
        bounds: RenderBounds
    ): void {
        const radius = size / 2;
        const shape = this.shape ??= new Shape(gl);
        shape.upload(geometry.circle(x + radius, y, radius));
        shape.draw(bounds, { color: hexToRgba(color) });
    }

    private drawTooltipBackground(
        gl: WebGL2RenderingContext,
        x: number, 
        y: number, 
        width: number, 
        height: number, 
        bounds: RenderBounds
    ): void {
        const radius = 3;
        const shape = this.shape ??= new Shape(gl);
        shape.upload(geometry.roundedRect(x, y, width, height, { radius, segments: 6 }));
        shape.draw(bounds, { color: [0, 0, 0, 0.7] }); // Semi-transparent black
    }
}
