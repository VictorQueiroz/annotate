#version 450
#ifdef WEB
attribute float corner;
attribute vec4 line,color;
attribute float width;
uniform vec2 size;
#define OUT(i) varying
#else
#define corner float(gl_VertexIndex)
layout(location=0) in vec4 line;
layout(location=1) in float width;
layout(location=2) in vec4 color;
layout(push_constant) uniform View { vec2 size; };
#define OUT(i) layout(location=i) out
#endif
OUT(0) vec4 paint;
OUT(1) vec2 body;
OUT(2) float cut;
OUT(3) vec2 place;
void main() {
  vec2 along = line.zw - line.xy;
  float extent = length(along);
  vec2 ahead = extent > 0.0 ? along / extent : vec2(0.0), side = vec2(-ahead.y, ahead.x);
  float end = floor(corner/2.0), turn = mod(corner,2.0) - 0.5;
  // A round one needs room for its ends. Those that are round or upright have a soft border, of as much as they cover
  // of each pixel. With that, an edge can be between two pixels, and does not jump from one to the next.
  cut = width < 0.0 || along.x == 0.0 || along.y == 0.0 ? 0.0 : 1.0;
#ifndef WEB
  // Single-sampled targets need analytic coverage even on diagonals.
  float diagonal = cut;
  cut = 0.0;
#endif
  float border = cut == 0.0 ? 1.0 : 0.0, more = max(-width, 0.0) / 2.0 + border;
  // Most are columns that fill whole pixels from side to side. Those need none there, which is a third of the work.
  float across = along.x == 0.0 ? line.x : line.y;
  vec2 sides = fract(vec2(across - width / 2.0, across + width / 2.0) + 0.001);
  float wide = abs(width) + (width > 0.0 && max(sides.x, sides.y) < 0.002 ? 0.0 : 2.0 * border);
#ifndef WEB
  if(diagonal>0.0)wide=abs(width)+2.0;
#endif
  vec2 at = mix(line.xy, line.zw, end) + ahead * more * (end * 2.0 - 1.0) + side * wide * turn;
  body = vec2(extent, width);
  place = vec2(end * extent + more * (end * 2.0 - 1.0), wide * turn);
  gl_Position = vec4(at.x / size.x * 2.0 - 1.0, 1.0 - at.y / size.y * 2.0, 0.0, 1.0);
#ifndef WEB
  gl_Position.y=-gl_Position.y;
#endif
  paint = vec4(color.rgb * color.a, color.a);
}
