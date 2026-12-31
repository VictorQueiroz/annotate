#version 450
#ifdef WEB
precision highp float;
#define IN(i) varying
#define result gl_FragColor
#define lookup texture2D
uniform highp sampler2D pixels, previous;
uniform int phase;
uniform float side;
#define threshold texture2D(previous,gl_FragCoord.xy/side).rgb
uniform vec4 m[11];
#else
#define IN(i) layout(location=i) in
#define lookup texture
layout(binding=2) uniform sampler2D previous;
layout(push_constant) uniform Control { int phase; };
#define threshold texelFetch(previous,ivec2(gl_FragCoord.xy),0).rgb
layout(binding=0) uniform sampler2D pixels;
layout(binding=1) uniform Material { vec4 m[11]; };
layout(location=0) out vec4 result;
#endif
IN(0) vec4 color;
IN(1) vec4 N;
IN(2) vec4 T;
IN(3) vec4 uv0;
IN(4) vec4 uv1;
IN(5) vec4 uv2;
IN(6) vec4 uv3;

float wrap(float i,float n,float mode){
  if(mode==1.0)return clamp(i,0.0,n-1.0);
  if(mode==2.0){float k=mod(i,2.0*n);return min(k,2.0*n-1.0-k);}
  return mod(i,n);
}
vec4 readPixel(vec2 p,vec4 rect,vec2 size,bool srgb){
  vec2 mode=mod(rect.zw,4.0);
  float x=wrap(p.x,size.x,mode.x), y=wrap(p.y,size.y,mode.y);
  // Split row offsets before multiplication to retain exact addresses above 2^24 texels.
  float width=m[3].x;
  float lo=rect.x+x+mod(y,1024.0)*size.x;
  float hi=rect.y+floor(y/1024.0)*size.x*(1024.0/width);
  lo+=fract(hi)*width;
  vec2 at=vec2(mod(lo,width),floor(hi)+floor(lo/width));
  vec4 value=lookup(pixels,(at+0.5)/m[3].xy);
  if(srgb)value.rgb=mix(value.rgb/12.92,pow((value.rgb+0.055)/1.055,vec3(2.4)),step(vec3(0.04045),value.rgb));
  return value;
}
vec4 imageAt(vec4 rect,vec2 uv,bool srgb){
  if(rect.z==0.0)return vec4(1.0);
  vec2 size=floor(rect.zw/8.0);
  vec2 p=uv*size;
  if(mod(rect.z,8.0)>=4.0)return readPixel(floor(p),rect,size,srgb);
  vec2 base=floor(p-0.5),f=fract(p-0.5);
  return mix(mix(readPixel(base,rect,size,srgb),readPixel(base+vec2(1,0),rect,size,srgb),f.x),
             mix(readPixel(base+vec2(0,1),rect,size,srgb),readPixel(base+1.0,rect,size,srgb),f.x),f.y);
}
float visibility(float x,float a2){return x+sqrt(a2+(1.0-a2)*x*x);}
vec3 shade(vec3 rgb){
  if(m[2].z>0.5)return rgb;
  vec3 n=normalize(N.xyz);
  if(m[6].z>0.0 && dot(T.xyz,T.xyz)>0.0){
    vec3 v=imageAt(m[6],uv1.xy,false).rgb*2.0-1.0;
    vec3 t=normalize(T.xyz-n*dot(T.xyz,n));
    n=normalize((t*v.x+cross(n,t)*T.w*v.y)*m[0].w+n*v.z);
  }
  vec3 mr=imageAt(m[5],uv0.zw,false).rgb;
  float metal=clamp(m[0].x*(m[2].w>0.5?imageAt(m[10],uv3.xy,false).x:mr.z),0.0,1.0);
  float rough=clamp(m[0].y*(m[2].w>0.5?mr.x:mr.y),0.07,1.0);
  float ao=1.0+m[0].z*(imageAt(m[7],uv1.zw,false).x-1.0);
  float nl=max(0.0,dot(n,vec3(-0.36,0.48,0.8))), nv=max(0.001,n.z);
  float nh=max(0.0,dot(n,vec3(-0.18973666,0.2529822,0.9486833)));
  float a2=rough*rough*rough*rough,d=nh*nh*(a2-1.0)+1.0;
  vec3 f0=mix(vec3(0.04),rgb,metal),f=mix(f0,vec3(1.0),3.56e-7);
  vec3 diffuse=(1.0-f)*rgb*((1.0-metal)/3.14159265);
  vec3 specular=f*(a2/(3.14159265*d*d*visibility(nv,a2)*visibility(nl,a2)));
  vec3 ambient=rgb*((1.0-metal)*0.26)+f0*((0.32+0.16*n.y)*(1.0-0.45*rough));
  return (diffuse+specular)*(nl*2.4)+ambient*ao+m[1].rgb*imageAt(m[8],uv2.xy,true).rgb;
}
// RGB depth keys work even on WebGL 1 without depth textures or MRT.
// White marks exhausted pixels. Never filter or dither these attachments.
void main(){
  float key=floor(gl_FragCoord.z*16777215.0);
  if(phase==3 || phase==4){
    float last=dot(floor(threshold*255.0+0.5),vec3(65536.0,256.0,1.0));
    if(phase==3 ? key<=last : key!=last)discard;
  }
  vec4 base=imageAt(m[4],uv0.xy,true)*color;
  float alpha=clamp(base.a*m[1].w*imageAt(m[9],uv2.zw,false).x,0.0,1.0);
  if(m[2].x==1.0 && alpha<m[2].y)discard;
  if(phase==1){ result=vec4(0.0); return; }
  if(phase==2 || phase==3){
    if(alpha<=0.0)discard;
    result=vec4(floor(key/65536.0),mod(floor(key/256.0),256.0),mod(key,256.0),255.0)/255.0;
    return;
  }
  float coverage=phase==4 ? alpha : 1.0;
  result=vec4(mix(shade(base.rgb),vec3(1.0,0.32,0.008),N.w*0.56)*coverage,coverage);
}
