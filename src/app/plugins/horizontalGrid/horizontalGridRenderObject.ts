import { RenderObject, type RenderBounds, type RenderContext } from "@voltex-viewer/plugin-api";
import { Shape } from "@voltex-viewer/signal-utils";
import { GridLinePosition } from './horizontalGridPlugin';

export class HorizontalGridRenderObject {
    private shape: Shape | null = null;

    constructor(
        parent: RenderObject,
        private calculateGridPositions: (bounds: { height: number }) => GridLinePosition[],
        private visible: () => boolean,
    ) {
        parent.addChild({
            zIndex: -40,
            render: this.render.bind(this),
            dispose: () => this.shape?.delete(),
        });
    }
    
    render(context: RenderContext, bounds: RenderBounds): boolean {
        if (!this.visible()) {
            return false;
        }
        const { render } = context;
        const { gl } = render;
        
        // Get grid line positions from shared function
        const gridPositions = this.calculateGridPositions(bounds);
        
        if (gridPositions.length === 0) {
            return false;
        }
        
        const lineVertices: number[] = [];
        
        for (const position of gridPositions) {
            // Add horizontal grid line vertices
            lineVertices.push(
                0, position.y,
                bounds.width, position.y
            );
        }
        
        // Draw all grid lines in a single draw call
        const shape = this.shape ??= new Shape(gl);
        shape.upload({ layout: 'lines', points: lineVertices });
        shape.draw(bounds, { color: [0.2, 0.2, 0.2, 0.8], dash: { size: 4, direction: 'horizontal' } });

        return false;
    }
}
