attribute float timePosHigh;
attribute float timePosLow;
attribute float valuePos;
uniform vec2 u_bounds;
uniform float u_width;
uniform float u_timeOffsetHigh;
uniform float u_timeOffsetLow;
uniform float u_one;
uniform float u_pxPerSecond;
uniform float u_yScale;
uniform float u_yOffset;
uniform float u_nullValue;
uniform bool u_hasNullValue;

void main() {
    // Discard points with null values
    if (u_hasNullValue && abs(valuePos - u_nullValue) < 0.001) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
    }
    // Emulated double precision
    float diff = (timePosHigh - u_timeOffsetHigh) * u_one + (timePosLow - u_timeOffsetLow);
    
    vec2 screenPos = vec2(
        diff * u_pxPerSecond,
        (u_bounds.y - (valuePos + u_yOffset) * u_yScale * u_bounds.y) * 0.5
    );
    gl_Position = vec4((screenPos / u_bounds * 2.0 - 1.0) * vec2(1, -1), 0, 1);
    gl_PointSize = u_width;
}
