attribute vec2 position;
// The start and end times relative to the buffer's base, then the minimum and maximum values
attribute vec4 block;

uniform vec2 u_bounds;
uniform float u_width;
uniform float u_baseOffset;
uniform float u_pxPerSecond;
uniform float u_yScale;
uniform float u_yOffset;

void main() {
    float startX = (block.x + u_baseOffset) * u_pxPerSecond;
    float endX = (block.y + u_baseOffset) * u_pxPerSecond;

    // Grown by half the line width, to match the lines either side
    float topY = (u_bounds.y - (block.w + u_yOffset) * u_yScale * u_bounds.y) * 0.5 - u_width * 0.5;
    float bottomY = (u_bounds.y - (block.z + u_yOffset) * u_yScale * u_bounds.y) * 0.5 + u_width * 0.5;

    vec2 point = vec2(mix(startX, endX, position.x), mix(topY, bottomY, position.y + 0.5));
    gl_Position = vec4((point / u_bounds * 2.0 - 1.0) * vec2(1, -1), 0, 1);
}
