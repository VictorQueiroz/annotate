// Same 24-byte Stroke layout as stroke.vert; pixel-space analytic coverage.
struct Output {
 @builtin(position) p: vec4f,
 @location(0) paint: vec4f,
 @location(1) body: vec2f,
 @location(2) place: vec2f,
}
@group(0) @binding(0) var<uniform> size:vec2f;
@vertex fn vertex(@builtin(vertex_index) corner:u32,@location(0) line:vec4f,
 @location(1) width:f32,@location(2) color:vec4f)->Output {
 let along=line.zw-line.xy;
 let extent=length(along);
 let ahead=select(vec2f(0),along/extent,extent>0);
 let side=vec2f(-ahead.y,ahead.x);
 let end=f32(corner/2u);
 let turn=f32(corner%2u)-0.5;
 let cut=width>=0 && along.x!=0 && along.y!=0;
 let border=1.;
 let more=max(-width,0.)*0.5+border;
 let across=select(line.y,line.x,along.x==0);
 let sides=fract(vec2f(across-width/2.,across+width/2.)+0.001);
 let wide=abs(width)+select(2.*border,0.,!cut && width>0 && max(sides.x,sides.y)<0.002);
 let offset=more*(end*2.-1.);
 let at=mix(line.xy,line.zw,end)+ahead*offset+side*wide*turn;
 return Output(vec4f(at.x/size.x*2.-1.,1.-at.y/size.y*2.,0,1),
   vec4f(color.rgb*color.a,color.a),vec2f(extent,width),
   vec2f(end*extent+offset,wide*turn));
}
@fragment fn fragment(i:Output)->@location(0) vec4f {
 var cover=1.;
 if(i.body.y<0){
   cover=clamp(.5-i.body.y*.5-length(vec2f(i.place.x-clamp(i.place.x,0.,i.body.x),i.place.y)),0.,1.);
 }else{
   let h=i.body*.5;
   let at=vec2f(i.place.x-h.x,i.place.y);
   let both=clamp(min(at+.5,h)-max(at-.5,-h),vec2f(0),vec2f(1));
   cover=both.x*both.y;
 }
 return i.paint*cover;
}
