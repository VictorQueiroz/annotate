#version 450
#ifdef WEB
precision highp float;
#define IN(i) varying
#define color gl_FragColor
#else
layout(location=0) out vec4 color;
#define IN(i) layout(location=i) in
#endif
IN(0) vec4 paint;
IN(1) vec2 body;
IN(2) float cut;
IN(3) vec2 place;
void main() {
  float cover = 1.0;
  if (body.y < 0.0) {
    cover = clamp(0.5 - body.y / 2.0 - length(vec2(place.x - clamp(place.x, 0.0, body.x), place.y)), 0.0, 1.0);
  } else if (cut == 0.0) {
    vec2 half_ = vec2(body.x, body.y) / 2.0, at = vec2(place.x - half_.x, place.y);
    vec2 both = clamp(min(at + 0.5, half_) - max(at - 0.5, -half_), 0.0, 1.0);
    cover = both.x * both.y;
  }
  color = paint * cover;
}
