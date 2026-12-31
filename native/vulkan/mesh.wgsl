// Mirrors mesh.vert + mesh.frag. The sRGB target performs linear-light blending.
struct Output {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
  @location(1) N: vec4f,
  @location(2) T: vec4f,
  @location(3) uv0: vec4f,
  @location(4) uv1: vec4f,
  @location(5) uv2: vec4f,
  @location(6) uv3: vec4f,
}
@vertex fn vertex(@location(0) p:vec4f,@location(1) color:vec4f,@location(2) n:vec4f,
  @location(3) t:vec4f,@location(4) a:vec4f,@location(5) b:vec4f,@location(6) c:vec4f,@location(7) d:vec4f)->Output {
  return Output(vec4f(p.xyz,1),color,vec4f(n.xyz,p.w),t,a,b,c,d);
}
@group(0) @binding(0) var pixels:texture_2d<f32>;
@group(0) @binding(1) var<uniform> m:array<vec4f,11>;
fn wrap(i:i32,n:i32,mode:i32)->i32{
  if(mode==1){return clamp(i,0,n-1);}
  let k=((i%(2*n))+2*n)%(2*n);
  if(mode==2){return min(k,2*n-1-k);}
  return k%n;
}
fn readPixel(p:vec2i,rect:vec4i,size:vec2i,srgb:bool)->vec4f{
  let x=wrap(p.x,size.x,rect.z%4);
  let y=wrap(p.y,size.y,rect.w%4);
  let width=i32(m[3].x);
  let offset=rect.x+x+y*size.x;
  let value=textureLoad(pixels,vec2i(offset%width,rect.y+offset/width),0);
  if(srgb){
    let rgb=select(value.rgb/12.92,pow((value.rgb+0.055)/1.055,vec3f(2.4)),value.rgb>=vec3f(0.04045));
    return vec4f(rgb,value.a);
  }
  return value;
}
fn imageAt(map:vec4f,uv:vec2f,srgb:bool)->vec4f{
  if(map.z==0){return vec4f(1);}
  let rect=vec4i(map);
  let size=rect.zw/8;
  let p=uv*vec2f(size);
  if(rect.z%8>=4){return readPixel(vec2i(floor(p)),rect,size,srgb);}
  let base=vec2i(floor(p-0.5));
  let f=fract(p-0.5);
  return mix(mix(readPixel(base,rect,size,srgb),readPixel(base+vec2i(1,0),rect,size,srgb),f.x),
             mix(readPixel(base+vec2i(0,1),rect,size,srgb),readPixel(base+vec2i(1),rect,size,srgb),f.x),f.y);
}
fn visibility(x:f32,a2:f32)->f32{return x+sqrt(a2+(1.0-a2)*x*x);}
fn shade(i:Output,rgb:vec3f)->vec3f{
  if(m[2].z>0.5){return rgb;}
  var n=normalize(i.N.xyz);
  if(m[6].z>0 && dot(i.T.xyz,i.T.xyz)>0){
    let v=imageAt(m[6],i.uv1.xy,false).rgb*2.0-1.0;
    let t=normalize(i.T.xyz-n*dot(i.T.xyz,n));
    n=normalize((t*v.x+cross(n,t)*i.T.w*v.y)*m[0].w+n*v.z);
  }
  let mr=imageAt(m[5],i.uv0.zw,false).rgb;
  let metal=clamp(m[0].x*select(mr.z,imageAt(m[10],i.uv3.xy,false).x,m[2].w>0.5),0.0,1.0);
  let rough=clamp(m[0].y*select(mr.y,mr.x,m[2].w>0.5),0.07,1.0);
  let ao=1.0+m[0].z*(imageAt(m[7],i.uv1.zw,false).x-1.0);
  let nl=max(0.0,dot(n,vec3f(-0.36,0.48,0.8)));
  let nv=max(0.001,n.z);
  let nh=max(0.0,dot(n,vec3f(-0.18973666,0.2529822,0.9486833)));
  let a2=rough*rough*rough*rough;
  let d=nh*nh*(a2-1.0)+1.0;
  let f0=mix(vec3f(0.04),rgb,metal);
  let f=mix(f0,vec3f(1.0),3.56e-7);
  let diffuse=(1.0-f)*rgb*((1.0-metal)/3.14159265);
  let specular=f*(a2/(3.14159265*d*d*visibility(nv,a2)*visibility(nl,a2)));
  let ambient=rgb*((1.0-metal)*0.26)+f0*((0.32+0.16*n.y)*(1.0-0.45*rough));
  return (diffuse+specular)*(nl*2.4)+ambient*ao+m[1].rgb*imageAt(m[8],i.uv2.xy,true).rgb;
}
@group(0) @binding(2) var previous:texture_2d<f32>;
override phase:u32;
@fragment fn fragment(i:Output)->@location(0) vec4f{
  let key=u32(i.position.z*16777215.0);
  if(phase==3 || phase==4){
    let bytes=vec3u(round(textureLoad(previous,vec2i(i.position.xy),0).rgb*255.0));
    let last=bytes.x*65536u+bytes.y*256u+bytes.z;
    if(select(key!=last,key<=last,phase==3)){discard;}
  }
  let base=imageAt(m[4],i.uv0.xy,true)*i.color;
  let alpha=clamp(base.a*m[1].w*imageAt(m[9],i.uv2.zw,false).x,0.0,1.0);
  if(m[2].x==1 && alpha<m[2].y){discard;}
  if(phase==1){return vec4f(0);}
  if(phase==2 || phase==3){
    if(alpha<=0){discard;}
    return vec4f(vec3f(vec3u(key/65536u,(key/256u)%256u,key%256u))/255.0,1);
  }
  let coverage=select(1.0,alpha,phase==4);
  return vec4f(mix(shade(i,base.rgb),vec3f(1.0,0.32,0.008),i.N.w*0.56)*coverage,coverage);
}
