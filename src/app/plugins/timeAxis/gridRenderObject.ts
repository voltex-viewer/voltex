import { type RenderContext, RenderObject, type RenderBounds } from "@voltex-viewer/plugin-api";
import { Shape, type Vec4 } from "@voltex-viewer/signal-utils";
import { getAxisTicks } from './timeTicks';
import type { TimeAxisConfig } from './timeAxisPlugin';

export class GridRenderObject {
    private shape: Shape | null = null;

    constructor(parent: RenderObject, private config: TimeAxisConfig) {
        parent.addChild({
            zIndex: -50,
            render: this.render.bind(this),
            dispose: () => this.shape?.delete(),
        });
    }

    render(context: RenderContext, bounds: RenderBounds): boolean {
        const { render, state } = context;
        const { gl } = render;

        const ticks = getAxisTicks(state, bounds.width, this.config.timeZone);
        const realtime = state.timeMode === 'realtime';

        const normal: number[] = [];
        const strong: number[] = [];
        for (const tick of ticks.minor) {
            const x = Math.round(tick.x);
            if (x < 0 || x > bounds.width) continue;
            normal.push(x, 0, x, bounds.height);
        }
        for (const tick of ticks.major) {
            const x = Math.round(tick.x);
            if (x < 0 || x > bounds.width) continue;
            (realtime ? strong : normal).push(x, 0, x, bounds.height);
        }

        const shape = this.shape ??= new Shape(gl);
        const draw = (lines: number[], color: Vec4) => {
            shape.upload({ layout: 'lines', points: lines });
            shape.draw(bounds, { color, dash: { size: 4, direction: 'vertical' } });
        };
        draw(normal, [0.267, 0.267, 0.267, 0.8]);
        draw(strong, [0.45, 0.45, 0.45, 0.9]);

        return false;
    }
}
