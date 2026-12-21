import instancedLineVertexShader from './shaders/instancedLineVertex.glsl?raw';
import bevelJoinVertexShader from './shaders/bevelJoinVertex.glsl?raw';
import enumVertexShader from './shaders/enumVertex.glsl?raw';
import expandedEnumVertexShader from './shaders/expandedEnumVertex.glsl?raw';
import lineFragmentShader from './shaders/lineFragment.glsl?raw';
import enumFragmentShader from './shaders/enumFragment.glsl?raw';
import expandedEnumFragmentShader from './shaders/expandedEnumFragment.glsl?raw';
import dotVertexShader from './shaders/dotVertex.glsl?raw';
import dotFragmentShader from './shaders/dotFragment.glsl?raw';
import blockVertexShader from './shaders/blockVertex.glsl?raw';
import { WebGLUtils } from '@voltex-viewer/plugin-api';
import { TypedProgram } from '@voltex-viewer/signal-utils';

type Vec2 = [number, number];
type Vec4 = [number, number, number, number];

export type SharedUniforms = {
    u_bounds: Vec2;
    // How many seconds the buffer's base is after the left edge of the view
    u_baseOffset: number;
    u_pxPerSecond: number;
    u_color: Vec4;
    u_nullValue: number;
    u_hasNullValue: boolean;
};

export type PointUniforms = SharedUniforms & {
    u_width: number;
    u_yScale: number;
    u_yOffset: number;
};

export type InstancedLineUniforms = PointUniforms & {
    u_discrete: boolean;
};

export type EnumLineUniforms = SharedUniforms & {
    u_borderWidth: number;
};

export type ExpandedEnumUniforms = {
    u_bounds: Vec2;
    u_topY: number;
    u_topHeight: number;
    u_bottomY: number;
    u_bottomHeight: number;
    u_color: Vec4;
    u_nullValue: number;
    u_hasNullValue: boolean;
    u_borderWidth: number;
};

type Geometry = { buffer: WebGLBuffer; size: 2; };
type PerInstance<Size extends 1 | 2 | 4> = { buffer: WebGLBuffer; size: Size; stride: number; offset: number; divisor: 1; };

export type InstancedLineAttributes = {
    position: Geometry;
    pointA: PerInstance<2>;
    pointB: PerInstance<2>;
};

export type BevelJoinAttributes = InstancedLineAttributes & {
    pointC: PerInstance<2>;
};

export type BlockAttributes = {
    position: Geometry;
    block: PerInstance<4>;
};

export type DotAttributes = {
    point: { buffer: WebGLBuffer; size: 2; stride: number; offset: number; };
};

export type ExpandedEnumAttributes = {
    position: Geometry;
    edges: PerInstance<4>;
    value: PerInstance<1>;
};

export class WaveformShaders {
    instancedLine: TypedProgram<InstancedLineUniforms, InstancedLineAttributes>;
    bevelJoin: TypedProgram<PointUniforms, BevelJoinAttributes>;
    enumLine: TypedProgram<EnumLineUniforms, InstancedLineAttributes>;
    expandedEnum: TypedProgram<ExpandedEnumUniforms, ExpandedEnumAttributes>;
    dot: TypedProgram<PointUniforms, DotAttributes>;
    block: TypedProgram<PointUniforms, BlockAttributes>;

    constructor(gl: WebGL2RenderingContext, glUtils: WebGLUtils) {
        const instancedLineVS = glUtils.createShader('vertex-shader', instancedLineVertexShader);
        const bevelJoinVS = glUtils.createShader('vertex-shader', bevelJoinVertexShader);
        const enumVS = glUtils.createShader('vertex-shader', enumVertexShader);
        const expandedEnumVS = glUtils.createShader('vertex-shader', expandedEnumVertexShader);
        const lineFS = glUtils.createShader('fragment-shader', lineFragmentShader);
        const enumFS = glUtils.createShader('fragment-shader', enumFragmentShader);
        const expandedEnumFS = glUtils.createShader('fragment-shader', expandedEnumFragmentShader);
        const dotVS = glUtils.createShader('vertex-shader', dotVertexShader);
        const dotFS = glUtils.createShader('fragment-shader', dotFragmentShader);
        const blockVS = glUtils.createShader('vertex-shader', blockVertexShader);

        const instancedLineProgram = glUtils.createProgram(instancedLineVS, lineFS);
        const bevelJoinProgram = glUtils.createProgram(bevelJoinVS, lineFS);
        const enumLineProgram = glUtils.createProgram(enumVS, enumFS);
        const expandedEnumProgram = glUtils.createProgram(expandedEnumVS, expandedEnumFS);
        const dotProgram = glUtils.createProgram(dotVS, dotFS);
        const blockProgram = glUtils.createProgram(blockVS, lineFS);

        this.instancedLine = new TypedProgram<InstancedLineUniforms, InstancedLineAttributes>(gl, instancedLineProgram);
        this.bevelJoin = new TypedProgram<PointUniforms, BevelJoinAttributes>(gl, bevelJoinProgram);
        this.enumLine = new TypedProgram<EnumLineUniforms, InstancedLineAttributes>(gl, enumLineProgram);
        this.expandedEnum = new TypedProgram<ExpandedEnumUniforms, ExpandedEnumAttributes>(gl, expandedEnumProgram);
        this.dot = new TypedProgram<PointUniforms, DotAttributes>(gl, dotProgram);
        this.block = new TypedProgram<PointUniforms, BlockAttributes>(gl, blockProgram);

        // WebGL keeps them until the programs are deleted
        for (const shader of [instancedLineVS, bevelJoinVS, enumVS, expandedEnumVS, dotVS, blockVS, lineFS, enumFS, expandedEnumFS, dotFS]) {
            gl.deleteShader(shader);
        }
    }

    dispose(): void {
        for (const program of [this.instancedLine, this.bevelJoin, this.enumLine, this.expandedEnum, this.dot, this.block]) {
            program.delete();
        }
    }
}
