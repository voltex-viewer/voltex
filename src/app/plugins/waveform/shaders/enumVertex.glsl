attribute vec2 position;
// x is the time relative to the buffer's base, and y is the value
attribute vec2 pointA;
attribute vec2 pointB;

uniform vec2 u_bounds;
uniform float u_baseOffset;
uniform float u_pxPerSecond;

varying float v_value;
varying vec2 v_rectPosition;
varying vec2 v_rectSize;

void main() {
    // Pass the value to fragment shader for coloring
    v_value = pointA.y;

    float screenXA = (pointA.x + u_baseOffset) * u_pxPerSecond;
    float screenXB = (pointB.x + u_baseOffset) * u_pxPerSecond;
    // Interpolating could leave small gaps between neighbouring rectangles, so use the exact position of each edge
    float screenX = position.x < 0.5 ? screenXA : screenXB;
    float rectWidth = screenXB - screenXA;
    
    // position.y ranges from -0.5 to 0.5, scale to full viewport height
    vec2 point = vec2(screenX, u_bounds.y / 2.0 + position.y * u_bounds.y);
    
    // Pass rectangle dimensions and position for border detection
    v_rectSize = vec2(rectWidth, u_bounds.y);
    v_rectPosition = vec2(position.x * rectWidth, (position.y + 0.5) * v_rectSize.y);
    
    // Convert to clip space
    gl_Position = vec4((point / u_bounds * 2.0 - 1.0) * vec2(1, -1), 0, 1);
}
