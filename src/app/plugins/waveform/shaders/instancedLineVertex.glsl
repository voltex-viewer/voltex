attribute vec2 position;
// x is the time relative to the buffer's base, and y is the value
attribute vec2 pointA;
attribute vec2 pointB;

uniform vec2 u_bounds;
uniform float u_width;
uniform float u_baseOffset;
uniform float u_pxPerSecond;
uniform float u_yScale;
uniform float u_yOffset;
uniform bool u_discrete;
uniform float u_nullValue;
uniform bool u_hasNullValue;

void main() {
    // Discard line segments connected to null values
    if (u_hasNullValue && (abs(pointA.y - u_nullValue) < 0.001 || abs(pointB.y - u_nullValue) < 0.001)) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    // Use the same calculation for both points so that each line starts exactly where the previous one ended
    float screenXA = (pointA.x + u_baseOffset) * u_pxPerSecond;
    float screenXB = (pointB.x + u_baseOffset) * u_pxPerSecond;
    
    float screenYA = (u_bounds.y - (pointA.y + u_yOffset) * u_yScale * u_bounds.y) * 0.5;
    float screenYB;
    
    if (u_discrete) {
        screenYB = screenYA;  // Same Y as pointA for discrete
    } else {
        screenYB = (u_bounds.y - (pointB.y + u_yOffset) * u_yScale * u_bounds.y) * 0.5;
    }
    
    vec2 screenPointA = vec2(screenXA, screenYA);
    vec2 screenPointB = vec2(screenXB, screenYB);
    
    // Calculate perpendicular for line width
    vec2 lineDir = screenPointB - screenPointA;
    vec2 yBasis = length(lineDir) > 0.0 ? normalize(vec2(-lineDir.y, lineDir.x)) : vec2(0.0, 1.0);
    
    // Use conditional to select exact endpoint - avoids mix() precision issue
    // where A + (B-A)*1.0 may not equal B in floating point
    vec2 point = position.x < 0.5 ? screenPointA : screenPointB;
    point += yBasis * u_width * position.y;
    
    // Convert to clip space
    gl_Position = vec4((point / u_bounds * 2.0 - 1.0) * vec2(1, -1), 0, 1);
}
