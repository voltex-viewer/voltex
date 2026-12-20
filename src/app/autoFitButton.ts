import type { RenderObject, RenderBounds, RenderContext, MouseEvent } from "@voltex-viewer/plugin-api";
import { px } from "@voltex-viewer/plugin-api";
import { geometry, Shape, type Geometry } from "@voltex-viewer/signal-utils";

export class AutoFitButton {
    private autoFit: boolean = true;
    private shapes: { background: Shape; border: Shape; icon: Shape } | null = null;
    private shapesSize = 0;

    private readonly size = 24;
    private readonly padding = 4;

    readonly renderObject: RenderObject;

    constructor(
        parent: RenderObject,
        private scrollbarWidth: number,
        private onToggle: () => void,
    ) {
        this.renderObject = parent.addChild({
            zIndex: 3001,
            viewport: true,
            x: px(0),
            y: px(this.padding),
            width: px(this.size),
            height: px(this.size),
            render: (context: RenderContext, bounds: RenderBounds): boolean => {
                this.render(context, bounds);
                return false;
            },
            onMouseDown: (event: MouseEvent) => {
                event.stopPropagation();
                if (event.button === 0) {
                    this.onToggle();
                }
                return { preventDefault: true, captureMouse: true };
            },
            onMouseMove: (event: MouseEvent) => {
                event.stopPropagation();
                return { preventDefault: true };
            },
            onMouseUp: (event: MouseEvent) => {
                event.stopPropagation();
            }
        });
    }

    get enabled(): boolean {
        return this.autoFit;
    }

    setAutoFit(enabled: boolean): void {
        this.autoFit = enabled;
    }

    updateLayout(containerWidth: number): void {
        this.renderObject.x = px(containerWidth - this.size - this.padding - this.scrollbarWidth);
    }

    private ensureShapes(gl: WebGL2RenderingContext, size: number): { background: Shape; border: Shape; icon: Shape } {
        this.shapes ??= { background: new Shape(gl), border: new Shape(gl), icon: new Shape(gl) };
        if (this.shapesSize === size) return this.shapes;

        const padding = 1;
        const cornerRadius = 4;
        const borderWidth = 1;

        this.shapes.background.upload(geometry.roundedRect(padding, padding, size - padding * 2, size - padding * 2, { radius: cornerRadius }));

        // Half of the line's width falls outside its path, so move it in to keep it within the background
        const inset = padding + borderWidth / 2;
        const borderSize = size - padding * 2 - borderWidth;
        this.shapes.border.upload(geometry.roundedRectOutline(inset, inset, borderSize, borderSize, { radius: cornerRadius - borderWidth / 2 }));

        this.shapes.icon.upload(this.iconGeometry(size));

        this.shapesSize = size;
        return this.shapes;
    }

    private render(context: RenderContext, bounds: RenderBounds): void {
        const { gl } = context.render;

        const size = Math.min(bounds.width, bounds.height);
        const shapes = this.ensureShapes(gl, size);

        shapes.background.draw(bounds, {
            color: this.autoFit ? [0.14, 0.16, 0.20, 0.95] : [0.12, 0.14, 0.18, 0.8],
        });
        shapes.border.draw(bounds, {
            color: this.autoFit ? [0.3, 0.5, 0.7, 0.8] : [0.25, 0.27, 0.32, 0.6],
        });

        // Draw icon (dynamic based on autoFit state)
        shapes.icon.draw(bounds, {
            color: this.autoFit ? [0.45, 0.75, 1.0, 1.0] : [0.4, 0.42, 0.47, 0.8],
        });
    }

    private iconGeometry(size: number): Geometry {
        const cx = size / 2;
        const cy = size / 2;
        const iconSize = size * 0.6;
        const arrowLen = iconSize * 0.35;
        const arrowHead = iconSize * 0.2;
        const arrowWidth = 1.5;
        const offset = iconSize * 0.15;

        const directions = [
            { dx: 1, dy: -1 },
            { dx: 1, dy: 1 },
            { dx: -1, dy: 1 },
            { dx: -1, dy: -1 },
        ];

        const points: number[] = [];
        for (const dir of directions) {
            const startX = cx + dir.dx * offset;
            const startY = cy + dir.dy * offset;
            const endX = cx + dir.dx * arrowLen;
            const endY = cy + dir.dy * arrowLen;

            const perpX = -dir.dy * arrowWidth / 2;
            const perpY = dir.dx * arrowWidth / 2;
            points.push(
                startX + perpX, startY + perpY,
                startX - perpX, startY - perpY,
                endX + perpX, endY + perpY,

                endX + perpX, endY + perpY,
                startX - perpX, startY - perpY,
                endX - perpX, endY - perpY,

                endX, endY,
                endX - dir.dx * arrowHead + dir.dy * arrowHead * 0.5, endY - dir.dy * arrowHead - dir.dx * arrowHead * 0.5,
                endX - dir.dx * arrowHead - dir.dy * arrowHead * 0.5, endY - dir.dy * arrowHead + dir.dx * arrowHead * 0.5,
            );
        }
        return { layout: 'triangles', points };
    }
}
