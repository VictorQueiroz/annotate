#version 450
#ifdef WEB
#define ATTR(i) attribute
#define OUT(i) varying
#else
#define ATTR(i) layout(location=i) in
#define OUT(i) layout(location=i) out
#endif
ATTR(0) vec4 position;
ATTR(1) vec4 tint;
ATTR(2) vec4 normal;
ATTR(3) vec4 tangent;
ATTR(4) vec4 a;
ATTR(5) vec4 b;
ATTR(6) vec4 c;
ATTR(7) vec4 d;
OUT(0) vec4 color;
OUT(1) vec4 N;
OUT(2) vec4 T;
OUT(3) vec4 uv0;
OUT(4) vec4 uv1;
OUT(5) vec4 uv2;
OUT(6) vec4 uv3;
void main(){
  color=tint;
  N=vec4(normal.xyz,position.w);
  T=tangent;
  uv0=a; uv1=b; uv2=c; uv3=d;
#ifdef WEB
  gl_Position=vec4(position.xy,position.z*2.0-1.0,1.0);
#else
  gl_Position=vec4(position.x,-position.y,position.z,1.0);
#endif
}
