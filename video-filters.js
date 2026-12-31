// Video filters shared by Preview, Program and the source filter monitor.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.ProLiveFilters=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const defaults=()=>({keyEnabled:false,keyColor:'#00ff00',similarity:25,smoothness:12,spill:20,brightness:0,contrast:0,saturation:100});
  const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
  function rgb(hex){
    const n=parseInt(/^#[0-9a-f]{6}$/i.test(hex)?hex.slice(1):'00ff00',16);
    return [((n>>16)&255)/255,((n>>8)&255)/255,(n&255)/255];
  }
  function chroma(r,g,b){return [-.114572*r-.385428*g+.5*b,.5*r-.454153*g-.045847*b];}
  function smooth(a,b,x){const t=clamp((x-a)/Math.max(.0001,b-a));return t*t*(3-2*t);}
  function active(f){return !!f&&(f.keyEnabled||f.brightness!==0||f.contrast!==0||f.saturation!==100);}
  // Also used when a device cannot create a WebGL context.
  function processPixels(data,settings){
    const f={...defaults(),...settings},key=chroma(...rgb(f.keyColor));
    const sim=f.similarity/100,soft=Math.max(.001,f.smoothness/100),spill=Math.max(.001,f.spill/100);
    const contrast=1+f.contrast/100,sat=f.saturation/100,bright=f.brightness/100;
    for(let i=0;i<data.length;i+=4){
      let r=data[i]/255,g=data[i+1]/255,b=data[i+2]/255,a=data[i+3]/255;
      if(f.keyEnabled){
        const c=chroma(r,g,b),d=Math.hypot(c[0]-key[0],c[1]-key[1]);
        a*=smooth(sim,sim+soft,d);
        const keep=f.spill>0?smooth(sim,sim+spill,d):1,l=.2126*r+.7152*g+.0722*b;
        r=l+(r-l)*keep;g=l+(g-l)*keep;b=l+(b-l)*keep;
      }
      const l=.2126*r+.7152*g+.0722*b;
      r=(l+(r-l)*sat-.5)*contrast+.5+bright;
      g=(l+(g-l)*sat-.5)*contrast+.5+bright;
      b=(l+(b-l)*sat-.5)*contrast+.5+bright;
      data[i]=clamp(r)*255;data[i+1]=clamp(g)*255;data[i+2]=clamp(b)*255;data[i+3]=clamp(a)*255;
    }
    return data;
  }
  const vertex=`attribute vec2 position; attribute vec2 uv; varying vec2 tex; uniform float flipY;
    void main(){gl_Position=vec4(position,0.,1.);tex=vec2(uv.x,mix(uv.y,1.-uv.y,flipY));}`;
  const fragment=`precision mediump float; varying vec2 tex; uniform sampler2D image;
    uniform vec3 keyColor; uniform float enabled,similarity,softness,spill,brightness,contrast,saturation;
    vec2 chroma(vec3 c){return vec2(dot(c,vec3(-.114572,-.385428,.5)),dot(c,vec3(.5,-.454153,-.045847)));}
    void main(){
      vec4 c=texture2D(image,tex);
      if(enabled>.5){
        float d=distance(chroma(c.rgb),chroma(keyColor));
        c.a*=smoothstep(similarity,similarity+max(.001,softness),d);
        float keep=spill>0.?smoothstep(similarity,similarity+max(.001,spill),d):1.;
        float l=dot(c.rgb,vec3(.2126,.7152,.0722));c.rgb=mix(vec3(l),c.rgb,keep);
      }
      float l=dot(c.rgb,vec3(.2126,.7152,.0722));
      c.rgb=mix(vec3(l),c.rgb,saturation);
      c.rgb=clamp((c.rgb-.5)*(1.+contrast)+.5+brightness,0.,1.);
      gl_FragColor=c;
    }`;
  function createRenderer(){
    let glCanvas,gl,program,texture,uniforms,failed=false;
    function init(){
      if(gl||failed)return !!gl;
      try{
        glCanvas=document.createElement('canvas');
        gl=glCanvas.getContext('webgl',{alpha:true,premultipliedAlpha:false,preserveDrawingBuffer:true,antialias:false});
        if(!gl)throw new Error('WebGL unavailable');
        const shader=(type,src)=>{const sh=gl.createShader(type);gl.shaderSource(sh,src);gl.compileShader(sh);if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(sh));return sh;};
        program=gl.createProgram();gl.attachShader(program,shader(gl.VERTEX_SHADER,vertex));gl.attachShader(program,shader(gl.FRAGMENT_SHADER,fragment));gl.linkProgram(program);
        if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
        gl.useProgram(program);
        const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,0,0, 1,-1,1,0, -1,1,0,1, 1,1,1,1]),gl.STATIC_DRAW);
        for(const [name,offset] of [['position',0],['uv',8]]){
          const loc=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,2,gl.FLOAT,false,16,offset);
        }
        texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
        for(const [p,v] of [[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR],[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]])gl.texParameteri(gl.TEXTURE_2D,p,v);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
        uniforms=Object.fromEntries(['keyColor','enabled','similarity','softness','spill','brightness','contrast','saturation','flipY'].map(n=>[n,gl.getUniformLocation(program,n)]));
        return true;
      }catch{failed=true;gl=null;return false;}
    }
    return function render(input,width,height,settings,cache){
      const f={...defaults(),...settings};
      if(!active(f))return input;
      // Bound processing cost on mobile devices.
      const gpu=init()&&!gl.isContextLost(),maxEdge=gpu?1280:640;
      const scale=Math.min(1,maxEdge/Math.max(width,height),Math.sqrt(maxEdge*maxEdge/(width*height)));
      const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
      const canvas=cache.filterCanvas||(cache.filterCanvas=document.createElement('canvas'));
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
      const ctx=canvas.getContext('2d',{willReadFrequently:failed});
      if(gpu){
        try{
          if(glCanvas.width!==w||glCanvas.height!==h){glCanvas.width=w;glCanvas.height=h;}
          gl.viewport(0,0,w,h);gl.useProgram(program);gl.bindTexture(gl.TEXTURE_2D,texture);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,input);
          gl.uniform3fv(uniforms.keyColor,rgb(f.keyColor));
          // ImageBitmap uploads ignore UNPACK_FLIP_Y_WEBGL.
          gl.uniform1f(uniforms.flipY,typeof ImageBitmap!=='undefined'&&input instanceof ImageBitmap?1:0);
          for(const [n,v] of Object.entries({enabled:f.keyEnabled?1:0,similarity:f.similarity/100,softness:f.smoothness/100,spill:f.spill/100,brightness:f.brightness/100,contrast:f.contrast/100,saturation:f.saturation/100}))gl.uniform1f(uniforms[n],v);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
          if(gl.getError()!==gl.NO_ERROR)throw new Error('WebGL rendering failed');
          ctx.clearRect(0,0,w,h);ctx.drawImage(glCanvas,0,0);return canvas;
        }catch{failed=true;gl=null;}
      }
      ctx.clearRect(0,0,w,h);ctx.drawImage(input,0,0,w,h);
      const pixels=ctx.getImageData(0,0,w,h);processPixels(pixels.data,f);ctx.putImageData(pixels,0,0);return canvas;
    };
  }
  return {defaults,active,processPixels,createRenderer};
});
