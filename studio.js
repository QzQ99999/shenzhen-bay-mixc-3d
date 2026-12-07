/* A world-space studio sweep and a soft directional light for the WebGL viewer. */
(() => {
  "use strict";

  const size = 1024;
  const azimuth = 253 * Math.PI / 180;
  const altitude = 30 * Math.PI / 180;
  const keyDirection = [Math.cos(azimuth) * Math.cos(altitude), Math.sin(azimuth) * Math.cos(altitude), Math.sin(altitude)];
  const lightLevels = [1, 1, 1.10]; // Main light, ambient light, and studio floor.
  const keyGLSL = `uniform vec3 studioKeyDirection;`;
  const shadowGLSL = `
    ${keyGLSL}
    uniform vec3 studioLightLevels; // key, fill, and studio floor intensity
    uniform float studioShadowAmount;
    uniform sampler2D studioShadow;
    uniform vec4 studioShadowBox;   // projected XY minimum, world width, world units per texel
    uniform vec2 studioHeightRange; // minimum Z, height
    vec2 studioMoments(vec2 uv, float lod) {
      vec4 m = textureLod(studioShadow, uv, lod);
      return vec2(dot(m.rg, vec2(65280.,255.)), dot(m.ba, vec2(65280.,255.))) / 65535.;
    }
    vec2 studioFilter(vec2 uv, float radius) {
      float lod = max(0.,log2(radius*.5));
      float offset = .61*radius * studioShadowBox.w/studioShadowBox.z;
      vec2 result = studioMoments(uv,lod)*2.;
      // A circular footprint over the mip pyramid removes the square edge of a single large texel.
      for (int i=0; i<8; i++) {
        float a = (float(i)+.33)*.78539816;
        result += studioMoments(uv + offset*vec2(cos(a),sin(a)),lod);
      }
      return result * .1;
    }
    vec2 studioUV(vec3 p) {
      return (p.xy - studioKeyDirection.xy/studioKeyDirection.z*p.z - studioShadowBox.xy) / studioShadowBox.z;
    }
    float studioVisibility(vec3 p, vec3 normal) {
      if (studioShadowAmount == 0.) return 1.;
      vec2 uv = studioUV(p);
      if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) return 1.;
      float h = (p.z - studioHeightRange.x) / studioHeightRange.y;
      // A neighbourhood moment ratio estimates blocker height even at a silhouette.
      // Distance from blocker to receiver sets the projected width of the area light.
      // Look beyond the widest possible penumbra; otherwise the blocker disappears
      // before its shadow reaches zero and the filter snaps to the contact radius.
      vec2 coarse = studioMoments(uv,6.45);
      float separation = max(coarse.y / max(coarse.x,.00006) - h,0.) * studioHeightRange.y;
      float radius = clamp(.14 * separation / studioShadowBox.w,1.45,43.);
      vec2 m = studioFilter(uv,radius);
      float slopeBias = 1. - max(dot(normal,studioKeyDirection),0.);
      float bias = studioShadowBox.w * (.17 + 1.2*slopeBias) / studioHeightRange.y;
      float depth = max(m.x - h - bias, 0.);
      float variance = max(m.y - m.x*m.x, .000003);
      float direct = variance / (variance + depth*depth);
      float soft = mix(direct,1.,.48*smoothstep(.045,.53,separation/studioShadowBox.z));
      vec2 edge = min(uv, 1.-uv);
      return mix(1., soft, studioShadowAmount * smoothstep(0., .045, min(edge.x,edge.y)));
    }
    float studioContact(vec3 p) {
      if (studioShadowAmount == 0.) return 0.;
      vec2 uv=studioUV(p);
      if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) return 0.;
      vec2 m=studioFilter(uv,11.);
      float occupancy=clamp(m.x*m.x/max(m.y,.000008),0.,1.);
      float blockerZ=m.y/max(m.x,.00001)*studioHeightRange.y+studioHeightRange.x;
      vec2 edge=min(uv,1.-uv);
      return studioShadowAmount * smoothstep(0.,.045,min(edge.x,edge.y)) *
        occupancy*exp(-max(0.,blockerZ-p.z)/(.060*studioShadowBox.z));
    }`;

  const casterVertex = `#version 300 es
    layout(location=0) in vec3 position;
    uniform vec2 placement;
    uniform vec3 travel;
    uniform vec4 studioShadowBox;
    uniform vec2 studioHeightRange;
    out float casterHeight;
    ${keyGLSL}
    void main() {
      float z = position.z * placement.y + placement.x + travel.z;
      vec2 projected = position.xy + travel.xy - (studioKeyDirection.xy / studioKeyDirection.z) * z;
      vec2 uv = (projected - studioShadowBox.xy) / studioShadowBox.z;
      casterHeight = (z - studioHeightRange.x) / studioHeightRange.y;
      gl_Position = vec4(2.*uv-1., 1.-2.*casterHeight, 1.);
    }`;
  const casterFragment = `#version 300 es
    precision highp float;
    in float casterHeight;
    uniform float casterFloor;
    out vec4 pixel;
    vec2 pack16(float x) {
      float v = floor(clamp(x,0.,1.) * 65535. + .5);
      float hi = floor(v / 256.);
      return vec2(hi, v - 256.*hi) / 255.;
    }
    void main() {
      if (casterHeight < casterFloor) discard;
      float h = clamp(casterHeight,0.,1.);
      pixel = vec4(pack16(h), pack16(h*h));
    }`;
  const groundVertex = `#version 300 es
    uniform mat4 camera;
    out vec4 nearWorld;
    out vec4 farWorld;
    out float screenY;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
      mat4 inv = inverse(camera);
      nearWorld = inv * vec4(p, -1., 1.);
      farWorld = inv * vec4(p, 1., 1.);
      screenY = p.y;
      gl_Position = vec4(p,0.,1.);
    }`;
  const groundFragment = `#version 300 es
    precision highp float;
    in vec4 nearWorld;
    in vec4 farWorld;
    in float screenY;
    uniform mat4 camera;
    uniform float floorZ;
    uniform vec3 pool; // centre and scale of the soft pool of light
    uniform float backdropLighting;
    out vec4 pixel;
    ${shadowGLSL}
    void main() {
      vec3 nearP = nearWorld.xyz / nearWorld.w;
      vec3 ray = normalize(farWorld.xyz * nearWorld.w - nearWorld.xyz * farWorld.w);
      float distant = .710 + .011 * (1.-smoothstep(-.1,1.,screenY));
      float value = distant * (.55 + .45 * studioLightLevels.y);
      gl_FragDepth = 1.;
      if (ray.z < -.00001 && nearP.z > floorZ) {
        vec3 p = nearP + ray * ((floorZ - nearP.z) / ray.z);
        vec2 xy = (p.xy-pool.xy) / pool.z;
        float illuminated = exp(-.83*dot(xy,xy));
        vec2 fill = xy - normalize(studioKeyDirection.xy)*.35;
        value += .136 * illuminated * studioLightLevels.x + .047*exp(-.23*dot(fill,fill))*studioLightLevels.y;
        float lit = studioVisibility(p,vec3(0.,0.,1.));
        value *= 1. - .27*(1.-lit)*min(studioLightLevels.x,1.) - .145*studioContact(p)*min(studioLightLevels.y,1.);
        vec4 clip = camera*vec4(p,1.);
        gl_FragDepth = clamp(.5+.5*clip.z/clip.w, 0., 1.);
      }
      // Subpixel dithering keeps the long neutral gradient clear of visible bands.
      float dither = fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
      value *= studioLightLevels.z;
      if (value > .92) value = 1. - .08*exp(-12.5*(value-.92));
      float backdrop = mix(222./255., value + dither/255., backdropLighting);
      pixel = vec4(vec3(backdrop),1.);
    }`;

  function locations(gl, program, names) {
    return Object.fromEntries(names.map(name => [name, gl.getUniformLocation(program,name)]));
  }
  const blend = (a,b,t) => a + (b-a)*t;
  function smooth(a,b,x) {
    const t = Math.min(1,Math.max(0,(x-a)/(b-a)));
    return t*t*(3-2*t);
  }
  class MallStudio {
    static shadowGLSL = shadowGLSL;
    constructor(gl, createProgram) {
      this.gl = gl;
      this.box = [0,0,1,1/size];
      this.range = [0,1];
      this.surfaceLocations = new WeakMap();
      this.ground = createProgram(gl,groundVertex,groundFragment);
      this.caster = createProgram(gl,casterVertex,casterFragment);
      this.floorUniform = locations(gl,this.ground,["camera","floorZ","pool","backdropLighting"]);
      this.castUniform = locations(gl,this.caster,["placement","travel","casterFloor","studioShadowBox","studioHeightRange","studioKeyDirection"]);
      this.shadowTexture = gl.createTexture();
      this.framebuffer = gl.createFramebuffer();
      this.depth = gl.createRenderbuffer();
      gl.bindTexture(gl.TEXTURE_2D,this.shadowTexture);
      gl.texStorage2D(gl.TEXTURE_2D,Math.log2(size)+1,gl.RGBA8,size,size);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.bindRenderbuffer(gl.RENDERBUFFER,this.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,size,size);
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.shadowTexture,0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,this.depth);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.bindRenderbuffer(gl.RENDERBUFFER,null);
      gl.bindTexture(gl.TEXTURE_2D,null);
      if (!complete) { this.dispose(); throw new Error("摄影棚投影纹理初始化失败。"); }
    }
    floorHeight(r) {
      const lowest = Math.min(...r.levels.map(l => r.elevation(l,1) + l.lo));
      const stackFloor = lowest - .017;
      const spreadFloor = blend(r.scene.assembledGround,stackFloor,r.spread);
      const focus = smooth(.68,1,r.focus);
      if (!focus) {
        this.singleGround = null;
        return spreadFloor;
      }
      const selected = r.byId.get(r.floorId);
      const cached = this.singleGround;
      if (!cached || cached.level !== selected || cached.width !== r.width || cached.height !== r.height) {
        const pose = {...r.preset("single"), yaw: r.yaw};
        const frame = r.framePose("single",pose);
        const bottom = r.elevation(selected,1) + selected.lo;
        const cosTilt = Math.cos(pose.tilt);
        const bottomDepth = frame.distance - cosTilt * (bottom - frame.target[2]);
        const focalPixels = r.height / (2 * Math.tan(pose.fov * Math.PI / 360));
        const pixels = Math.min(20,r.height * .2);
        // Invert the perspective projection of a vertical segment below the slab at the orbit center.
        const clearance = pixels * bottomDepth ** 2 /
          (focalPixels * Math.sin(pose.tilt) * frame.distance - pixels * cosTilt * bottomDepth);
        // Keep the receiver fixed in world space while the user orbits or zooms.
        this.singleGround = {level: selected, width: r.width, height: r.height, z: bottom - clearance};
      }
      return blend(spreadFloor,this.singleGround.z,focus);
    }
    bindLight(program) {
      const gl = this.gl;
      let u = this.surfaceLocations.get(program);
      if (!u) {
        u = locations(gl,program,["studioShadow","studioShadowBox","studioHeightRange","studioKeyDirection","studioShadowAmount","studioLightLevels"]);
        this.surfaceLocations.set(program,u);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,this.shadowTexture);
      gl.uniform1i(u.studioShadow,0);
      gl.uniform4fv(u.studioShadowBox,this.box);
      gl.uniform2fv(u.studioHeightRange,this.range);
      gl.uniform3fv(u.studioKeyDirection,keyDirection);
      gl.uniform1f(u.studioShadowAmount,this.shadowAmount);
      gl.uniform3fv(u.studioLightLevels,lightLevels);
    }
    updateShadow(r, levels) {
      const key = [r.spread,r.focus,r.focus > 0 ? r.floorId : "",r.groundHeight,
        r.transition ? [r.width,r.height] : ""].join(",");
      if (this.lastKey === key) return;
      const selected = r.byId.get(r.floorId);
      const slope = [keyDirection[0]/keyDirection[2],keyDirection[1]/keyDirection[2]];
      let minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity, high=r.groundHeight;
      let dxMin=0, dxMax=0, dyMin=0, dyMax=0;
      function includeTravel(travel,top) {
        if (!travel) return;
        const dx=travel[0]-slope[0]*travel[2], dy=travel[1]-slope[1]*travel[2];
        dxMin=Math.min(dxMin,dx); dxMax=Math.max(dxMax,dx);
        dyMin=Math.min(dyMin,dy); dyMax=Math.max(dyMax,dy);
        high=Math.max(high,top+travel[2]);
      }
      function include(x,y,z) {
        if (z < r.groundHeight) z=r.groundHeight;
        const px=x-slope[0]*z, py=y-slope[1]*z;
        minX=Math.min(minX,px); minY=Math.min(minY,py);
        maxX=Math.max(maxX,px); maxY=Math.max(maxY,py);
        high=Math.max(high,z);
      }
      for (const l of levels) {
        const z = r.elevation(l), scale = r.heightScale(l);
        includeTravel(l.travel,z+l.hi*scale);
        includeTravel(l.guideTravel,z+l.hi*scale);
        for (const [x,y] of l.hull) {
          include(x,y,z+l.lo*scale); include(x,y,z+l.hi*scale);
        }
      }
      // Keep the shadow map concentrated on the architectural scene while pieces leave.
      // Geometry still uses its entire real translation and clips at the map boundary.
      const margin = .5*Math.max(maxX-minX,maxY-minY,.02);
      minX += Math.max(-margin,dxMin); maxX += Math.min(margin,dxMax);
      minY += Math.max(-margin,dyMin); maxY += Math.min(margin,dyMax);
      const width = Math.max(maxX-minX,maxY-minY,.02)*1.18;
      this.box = [(minX+maxX-width)/2,(minY+maxY-width)/2,width,width/size];
      const height=Math.max(high-r.groundHeight,.003);
      // Store a nonzero height for touching geometry: its averaged moments also
      // carry a coverage estimate for the short ambient contact shadow.
      const pad=.095*height;
      this.range = [r.groundHeight-pad,height*1.015+pad];
      const gl=this.gl, u=this.castUniform;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,null);
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);
      gl.viewport(0,0,size,size);
      gl.clearBufferfv(gl.COLOR,0,new Float32Array(4));
      gl.clearBufferfv(gl.DEPTH,0,new Float32Array([1]));
      gl.useProgram(this.caster);
      gl.uniform3fv(u.studioKeyDirection,keyDirection);
      gl.uniform4fv(u.studioShadowBox,this.box);
      gl.uniform2fv(u.studioHeightRange,this.range);
      gl.uniform1f(u.casterFloor,pad/this.range[1]);
      for (const l of levels) {
        const base=r.elevation(l), scale=r.heightScale(l);
        // The guide views use the same solid plates in both levels of detail.
        const mesh = l===selected && r.focus>.55 ? r.fullMesh(l) : r.motionMesh(l);
        gl.bindVertexArray(mesh.vao);
        for (const range of mesh.ranges) {
          const travel=range.offset===null ? l.guideTravel : l.travel;
          if (!travel || !range.triangleCount || (range.mapOutline && l===selected && r.focus>0)) continue;
          const [elevation,verticalScale]=r.rangePlacement(range,base,scale);
          gl.uniform2f(u.placement,elevation,verticalScale);
          gl.uniform3fv(u.travel,travel);
          gl.drawElements(gl.TRIANGLES,range.triangleCount,mesh.indexType,range.triangleStart*mesh.indexBytes);
        }
      }
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.bindTexture(gl.TEXTURE_2D,this.shadowTexture);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
      this.lastKey=key;
    }
    draw(r,visibleLevels) {
      this.shadowAmount=smooth(.34,.85,r.spread);
      if (this.shadowAmount > 0) this.updateShadow(r,visibleLevels);
      const gl=this.gl, u=this.floorUniform, selected=r.byId.get(r.floorId);
      if (!selected.studioPool) {
        let lx=Infinity, ly=Infinity, hx=-Infinity, hy=-Infinity;
        for (const [x,y] of selected.hull) {
          lx=Math.min(lx,x); ly=Math.min(ly,y); hx=Math.max(hx,x); hy=Math.max(hy,y);
        }
        selected.studioPool=[(lx+hx)/2,(ly+hy)/2,Math.max(.04,hx-lx,hy-ly)];
      }
      const [x,y,s]=selected.studioPool;
      gl.useProgram(this.ground);
      this.bindLight(this.ground);
      gl.uniformMatrix4fv(u.camera,false,r.matrix);
      gl.uniform1f(u.floorZ,r.groundHeight);
      gl.uniform1f(u.backdropLighting,smooth(0,.6,r.spread));
      gl.uniform3f(u.pool,x*r.focus,y*r.focus,blend(.93,s*.98,r.focus));
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    dispose() {
      const gl=this.gl;
      gl.deleteTexture(this.shadowTexture); gl.deleteFramebuffer(this.framebuffer);
      gl.deleteRenderbuffer(this.depth); gl.deleteProgram(this.ground); gl.deleteProgram(this.caster);
    }
  }
  window.MallStudio = MallStudio;
})();
