import { RenderObjectArgs, type RenderBounds, type RenderContext, px } from "@voltex-viewer/plugin-api";
import { geometry, Shape } from "@voltex-viewer/signal-utils";

export function loadingOverlayRenderObject(): RenderObjectArgs & { updateChannelCount(count: number): void } {
    let channelCount = 0;
    let rotation = 0;
    let dot: Shape | null = null;

    return {
        zIndex: 10000,
        x: px(0),
        y: px(0),
        width: { type: 'percentage', value: 100 },
        height: { type: 'percentage', value: 100 },
        
        updateChannelCount(count: number) {
            channelCount = count;
        },
        
        render(context: RenderContext, bounds: RenderBounds): boolean {
            const gl = context.render.gl;
            const utils = context.render.utils;
            
            // Semi-transparent background - cover entire canvas
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.disable(gl.SCISSOR_TEST);
            gl.viewport(0, 0, context.canvas.width, context.canvas.height);
            gl.clearColor(0, 0, 0, 0.7);
            gl.clear(gl.COLOR_BUFFER_BIT);
            
            // Center position
            const centerX = bounds.x + bounds.width / 2;
            const centerY = bounds.y + bounds.height / 2;
            
            // Update rotation for animation
            rotation += 0.1;
            
            // Draw spinner dots
            const spinnerRadius = 25;
            const segments = 8;
            if (!dot) {
                dot = new Shape(gl);
                dot.upload(geometry.circle(0, 0, 5, 24));
            }
            for (let i = 0; i < segments; i++) {
                const angle = rotation + (i * Math.PI * 2) / segments;
                const opacity = 0.3 + (i / segments) * 0.7;
                dot.draw(bounds, {
                    color: [100/255, 150/255, 255/255, opacity],
                    offset: [centerX + Math.cos(angle) * spinnerRadius, centerY + Math.sin(angle) * spinnerRadius],
                });
            }
            
            // Draw channel count
            const countText = `${channelCount} channel${channelCount !== 1 ? 's' : ''} loaded`;
            const countFont = utils.getDefaultFont('normal', '13px');
            const countMetrics = utils.measureText(countText, countFont);
            utils.drawText(
                countText,
                centerX - countMetrics.renderWidth / 2,
                centerY + 45,
                bounds,
                {
                    fillStyle: '#aaaaaa',
                    font: countFont
                }
            );
            
            return true; // Request next frame for animation
        },

        dispose: () => dot?.delete(),
    };
}

