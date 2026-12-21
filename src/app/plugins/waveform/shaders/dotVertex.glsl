// x is the time relative to the buffer's base, and y is the value
attribute vec2 point;
uniform vec2 u_bounds;
uniform float u_width;
uniform float u_baseOffset;
uniform float u_pxPerSecond;
uniform float u_yScale;
uniform float u_yOffset;
uniform float u_nullValue;
uniform bool u_hasNullValue;

void main() {
    // Discard points with null values
    if (u_hasNullValue && abs(point.y - u_nullValue) < 0.001) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
    }
    vec2 screenPos = vec2(
        (point.x + u_baseOffset) * u_pxPerSecond,
        (u_bounds.y - (point.y + u_yOffset) * u_yScale * u_bounds.y) * 0.5
    );
    gl_Position = vec4((screenPos / u_bounds * 2.0 - 1.0) * vec2(1, -1), 0, 1);
    gl_PointSize = u_width;
}
