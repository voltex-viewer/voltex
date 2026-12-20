import { TypedProgram, TypedVAO, type AttributeConfig, type Vec2, type Vec4 } from './typedProgram';

type ShapeUniforms = {
    u_bounds: Vec2;
    u_offset: Vec2;
    u_color: Vec4;
    u_dashed: boolean;
    u_horizontal: boolean;
    u_dashSize: number;
};

type ShapeAttributes = {
    a_position: AttributeConfig;
};

type ShapeProgram = TypedProgram<ShapeUniforms, ShapeAttributes>;

export type GeometryLayout = 'lines' | 'triangles';

export interface Geometry {
    /** A list of x, y pairs, in pixels */
    points: Float32Array | number[];
    layout: GeometryLayout;
}

function roundedRectPoints(x: number, y: number, width: number, height: number, radius: number, segments: number): number[] {
    const r = Math.min(radius, width / 2, height / 2);
    const corners = [
        { cx: x + width - r, cy: y + r, startAngle: -Math.PI / 2 },
        { cx: x + width - r, cy: y + height - r, startAngle: 0 },
        { cx: x + r, cy: y + height - r, startAngle: Math.PI / 2 },
        { cx: x + r, cy: y + r, startAngle: Math.PI },
    ];
    const points: number[] = [];
    for (const corner of corners) {
        for (let i = 0; i <= segments; i++) {
            const angle = corner.startAngle + (i / segments) * (Math.PI / 2);
            points.push(corner.cx + Math.cos(angle) * r, corner.cy + Math.sin(angle) * r);
        }
    }
    return points;
}

function closedLine(outline: number[]): number[] {
    const points: number[] = [];
    for (let i = 0; i < outline.length; i += 2) {
        const next = (i + 2) % outline.length;
        points.push(outline[i], outline[i + 1], outline[next], outline[next + 1]);
    }
    return points;
}

function fillFromCentre(cx: number, cy: number, outline: number[]): number[] {
    const points: number[] = [];
    for (let i = 0; i < outline.length; i += 2) {
        const next = (i + 2) % outline.length;
        points.push(cx, cy, outline[i], outline[i + 1], outline[next], outline[next + 1]);
    }
    return points;
}

export const geometry = {
    rect(x: number, y: number, width: number, height: number): Geometry {
        const x1 = x + width;
        const y1 = y + height;
        return { layout: 'triangles', points: [x, y, x1, y, x, y1, x, y1, x1, y, x1, y1] };
    },

    rectOutline(x: number, y: number, width: number, height: number): Geometry {
        const x1 = x + width;
        const y1 = y + height;
        return { layout: 'lines', points: closedLine([x, y, x1, y, x1, y1, x, y1]) };
    },

    /** `segments` is the number of straight edges in each corner */
    roundedRect(x: number, y: number, width: number, height: number, { radius, segments = 8 }: { radius: number; segments?: number }): Geometry {
        const outline = roundedRectPoints(x, y, width, height, radius, segments);
        return { layout: 'triangles', points: fillFromCentre(x + width / 2, y + height / 2, outline) };
    },

    roundedRectOutline(x: number, y: number, width: number, height: number, { radius, segments = 8 }: { radius: number; segments?: number }): Geometry {
        const outline = roundedRectPoints(x, y, width, height, radius, segments);
        return { layout: 'lines', points: closedLine(outline) };
    },

    circle(cx: number, cy: number, radius: number, segments = 12): Geometry {
        const outline: number[] = [];
        for (let i = 0; i < segments; i++) {
            const angle = (i / segments) * 2 * Math.PI;
            outline.push(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
        }
        return { layout: 'triangles', points: fillFromCentre(cx, cy, outline) };
    },
};

export interface ShapeStyle {
    color: Vec4;
    /** How far to move the shape, in pixels */
    offset?: Vec2;
    /** Draws dashes `size` pixels long, with gaps of the same length */
    dash?: { size: number; direction: 'horizontal' | 'vertical' };
}

const vertexSource = `
    attribute vec2 a_position;
    uniform vec2 u_bounds;
    uniform vec2 u_offset;
    varying vec2 v_position;

    void main() {
        vec2 offsetPosition = a_position + u_offset;
        vec2 zeroToOne = offsetPosition / u_bounds;
        vec2 zeroToTwo = zeroToOne * 2.0;
        vec2 clipSpace = zeroToTwo - 1.0;
        gl_Position = vec4(clipSpace * vec2(1, -1), 0, 1);
        v_position = offsetPosition;
    }
`;

const fragmentSource = `
    precision mediump float;
    uniform vec4 u_color;
    uniform bool u_dashed;
    uniform bool u_horizontal;
    uniform float u_dashSize;
    varying vec2 v_position;

    void main() {
        if (u_dashed) {
            float dashCoord = u_horizontal ? v_position.x : v_position.y;
            float dashPos = mod(floor(dashCoord / u_dashSize), 2.0);
            if (dashPos > 0.5) {
                discard;
            }
        }
        gl_FragColor = u_color;
    }
`;

const programs = new WeakMap<WebGL2RenderingContext, ShapeProgram>();

function compile(gl: WebGL2RenderingContext, type: GLenum, source: string): WebGLShader {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const error = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error('Shader compilation error: ' + error);
    }
    return shader;
}

function shapeProgram(gl: WebGL2RenderingContext): ShapeProgram {
    let program = programs.get(gl);
    if (!program) {
        const vertexShader = compile(gl, gl.VERTEX_SHADER, vertexSource);
        const fragmentShader = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
        const glProgram = gl.createProgram()!;
        gl.attachShader(glProgram, vertexShader);
        gl.attachShader(glProgram, fragmentShader);
        gl.linkProgram(glProgram);
        gl.deleteShader(vertexShader);
        gl.deleteShader(fragmentShader);
        if (!gl.getProgramParameter(glProgram, gl.LINK_STATUS)) {
            const error = gl.getProgramInfoLog(glProgram);
            gl.deleteProgram(glProgram);
            throw new Error('Program linking error: ' + error);
        }
        program = new TypedProgram(gl, glProgram);
        programs.set(gl, program);
    }
    return program;
}

export class Shape {
    private readonly program: ShapeProgram;
    private readonly buffer: WebGLBuffer;
    private readonly vao: TypedVAO<ShapeAttributes>;
    private count = 0;
    private layout: GeometryLayout = 'triangles';

    constructor(private readonly gl: WebGL2RenderingContext) {
        this.program = shapeProgram(gl);
        this.buffer = gl.createBuffer();
        this.vao = this.program.createVAO({ a_position: { buffer: this.buffer, size: 2 } });
    }

    upload({ points, layout }: Geometry): void {
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points instanceof Float32Array ? points : new Float32Array(points), gl.DYNAMIC_DRAW);
        this.count = points.length / 2;
        this.layout = layout;
    }

    draw(bounds: { width: number; height: number }, style: ShapeStyle): void {
        if (this.count === 0) return;
        this.program.bind({
            u_bounds: [bounds.width, bounds.height],
            u_offset: style.offset ?? [0, 0],
            u_color: style.color,
            u_dashed: style.dash !== undefined,
            u_horizontal: style.dash?.direction === 'horizontal',
            u_dashSize: style.dash?.size ?? 1,
        }, this.vao);
        this.gl.drawArrays(this.layout === 'lines' ? this.gl.LINES : this.gl.TRIANGLES, 0, this.count);
        this.program.unbind();
    }

    delete(): void {
        this.vao.delete();
        this.gl.deleteBuffer(this.buffer);
    }
}
