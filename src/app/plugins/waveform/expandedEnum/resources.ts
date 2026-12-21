import type { TypedProgram, TypedVAO } from '@voltex-viewer/signal-utils';
import type { ExpandedEnumAttributes, ExpandedEnumUniforms } from '../waveformShaders';
import { topHeightRatio, trapezoidHeightRatio } from './animation';

const topEnd = topHeightRatio;
const bottomStart = topHeightRatio + trapezoidHeightRatio;

export const expandedGeometry = new Float32Array([
    // Top rectangle
    0, 0, 1, 0, 1, topEnd,
    0, 0, 1, topEnd, 0, topEnd,
    // Trapezoid
    0, topEnd, 1, topEnd, 1, bottomStart,
    0, topEnd, 1, bottomStart, 0, bottomStart,
    // Bottom rectangle
    0, bottomStart, 1, bottomStart, 1, 1,
    0, bottomStart, 1, 1, 0, 1,
]);

export type ExpandedEnumVAO = TypedVAO<ExpandedEnumAttributes>;

export class ExpandedEnumResources {
    readonly geometryBuffer: WebGLBuffer;

    constructor(private gl: WebGL2RenderingContext) {
        const buffer = gl.createBuffer();
        if (!buffer) throw new Error('Failed to create expanded enum geometry buffer');
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, expandedGeometry, gl.STATIC_DRAW);
        this.geometryBuffer = buffer;
    }

    createVAO(
        program: TypedProgram<ExpandedEnumUniforms, ExpandedEnumAttributes>,
        buffer: WebGLBuffer,
    ): ExpandedEnumVAO {
        return program.createVAO({
            position: { buffer: this.geometryBuffer, size: 2 },
            edges: { buffer, size: 4, stride: 20, offset: 0, divisor: 1 },
            value: { buffer, size: 1, stride: 20, offset: 16, divisor: 1 },
        });
    }

    dispose(): void {
        this.gl.deleteBuffer(this.geometryBuffer);
    }
}

export interface ExpandedInstanceBuffers {
    buffer: WebGLBuffer;
    // Each segment has the x position of its top left, top right, bottom left and bottom right corners in pixels, then its value
    data: Float32Array;
    capacity: number;
}

export function createInstanceBuffers(gl: WebGL2RenderingContext, initialCapacity: number): ExpandedInstanceBuffers {
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error('Failed to create instance buffers');

    return {
        buffer,
        data: new Float32Array(initialCapacity * 5),
        capacity: initialCapacity,
    };
}

export function ensureInstanceBufferCapacity(
    buffers: ExpandedInstanceBuffers,
    requiredCapacity: number
): void {
    if (buffers.capacity >= requiredCapacity) return;

    const newCapacity = Math.max(requiredCapacity, buffers.capacity * 2);
    buffers.data = new Float32Array(newCapacity * 5);
    buffers.capacity = newCapacity;
}

export function disposeInstanceBuffers(gl: WebGL2RenderingContext, buffers: ExpandedInstanceBuffers): void {
    gl.deleteBuffer(buffers.buffer);
}
