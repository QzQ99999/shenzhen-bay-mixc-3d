(() => {
  "use strict";

  const vertexSource = `#version 300 es
    layout(location=0) in vec3 position;
    uniform mat4 camera;
    uniform float elevation, verticalScale;
    void main() {
      gl_Position = camera * vec4(position.xy, position.z * verticalScale + elevation, 1.);
    }`;
  const fragmentSource = `#version 300 es
    precision highp int;
    uniform uint floorCode;
    layout(location=0) out uvec4 pixel;
    void main() {
      pixel = uvec4(floorCode & 255u, (floorCode >> 8u) & 255u, (floorCode >> 16u) & 255u, 255u);
    }`;
  const emptyPixel = new Uint32Array(4);
  const farDepth = new Float32Array([1]);

  class MallFloorPicker {
    constructor(renderer) {
      this.renderer = renderer;
      this.pixel = new Uint8Array(4);
      // WebGL invalidates programs, buffers and framebuffer attachments together.
      this.onLost = () => { this.target = null; };
      renderer.canvas.addEventListener("webglcontextlost", this.onLost);
    }

    createTarget(gl) {
      const program = gl.createProgram(), framebuffer = gl.createFramebuffer();
      const color = gl.createRenderbuffer(), depth = gl.createRenderbuffer();
      const shaders = [];
      try {
        for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
          const shader = gl.createShader(type);
          shaders.push(shader);
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
          gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.bindRenderbuffer(gl.RENDERBUFFER, color);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8UI, 1, 1);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, 1, 1);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error("无法创建楼层拾取缓冲区。");
        }
        const uniforms = {};
        for (const name of ["camera", "elevation", "verticalScale", "floorCode"]) {
          uniforms[name] = gl.getUniformLocation(program, name);
        }
        return {program, framebuffer, color, depth, uniforms};
      } catch (error) {
        gl.deleteProgram(program);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteRenderbuffer(color);
        gl.deleteRenderbuffer(depth);
        throw error;
      } finally {
        shaders.forEach(shader => gl.deleteShader(shader));
      }
    }

    pick(x, y) {
      const renderer = this.renderer;
      if (!renderer || renderer.disposed || renderer.lost) return null;
      const {gl, canvas, levels} = renderer;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!(x >= 0 && x < width && y >= 0 && y < height) || gl.isContextLost()) return null;

      const previous = {
        read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), draw: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING),
        renderbuffer: gl.getParameter(gl.RENDERBUFFER_BINDING), viewport: gl.getParameter(gl.VIEWPORT),
        vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING), program: gl.getParameter(gl.CURRENT_PROGRAM),
        blend: gl.isEnabled(gl.BLEND), scissor: gl.isEnabled(gl.SCISSOR_TEST), depthTest: gl.isEnabled(gl.DEPTH_TEST),
        depthFunc: gl.getParameter(gl.DEPTH_FUNC), depthMask: gl.getParameter(gl.DEPTH_WRITEMASK),
        colorMask: gl.getParameter(gl.COLOR_WRITEMASK)
      };
      try {
        const target = this.target ??= this.createTarget(gl);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        // Shift the displayed viewport so exactly the clicked device pixel lands
        // in our one-pixel target. The same matrix and VAOs preserve holes and occlusion.
        const px = Math.floor(x * gl.drawingBufferWidth / width);
        const py = gl.drawingBufferHeight - 1 - Math.floor(y * gl.drawingBufferHeight / height);
        gl.viewport(-px, -py, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.BLEND);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(true);
        gl.colorMask(true, true, true, true);
        gl.clearBufferuiv(gl.COLOR, 0, emptyPixel);
        gl.clearBufferfv(gl.DEPTH, 0, farDepth);
        gl.useProgram(target.program);
        const uniforms = target.uniforms;
        gl.uniformMatrix4fv(uniforms.camera, false, renderer.matrix);
        for (const level of levels) {
          const mesh = level.displayMesh;
          if (!mesh) continue;
          gl.uniform1ui(uniforms.floorCode, level.slot + 1);
          gl.uniform1f(uniforms.elevation, renderer.elevation(level));
          gl.uniform1f(uniforms.verticalScale, renderer.heightScale(level));
          gl.bindVertexArray(mesh.vao);
          gl.drawElements(gl.TRIANGLES, mesh.triangleCount, mesh.indexType, 0);
          if (mesh.lineCount) {
            gl.drawElements(gl.LINES, mesh.lineCount, mesh.indexType, mesh.triangleCount * mesh.indexBytes);
          }
        }
        this.pixel.fill(0);
        gl.readPixels(0, 0, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, this.pixel);
        const id = this.pixel[0] | (this.pixel[1] << 8) | (this.pixel[2] << 16);
        return levels[id - 1]?.floor.id ?? null;
      } finally {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous.read);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previous.draw);
        gl.bindRenderbuffer(gl.RENDERBUFFER, previous.renderbuffer);
        gl.viewport(...previous.viewport);
        gl.bindVertexArray(previous.vao);
        gl.useProgram(previous.program);
        gl.depthFunc(previous.depthFunc);
        gl.depthMask(previous.depthMask);
        gl.colorMask(...previous.colorMask);
        for (const [cap, enabled] of [[gl.SCISSOR_TEST, previous.scissor], [gl.BLEND, previous.blend], [gl.DEPTH_TEST, previous.depthTest]]) {
          if (enabled) gl.enable(cap); else gl.disable(cap);
        }
      }
    }

    dispose() {
      if (!this.renderer) return;
      const {gl, canvas} = this.renderer;
      canvas.removeEventListener("webglcontextlost", this.onLost);
      if (this.target) {
        const {program, framebuffer, color, depth} = this.target;
        gl.deleteProgram(program);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteRenderbuffer(color);
        gl.deleteRenderbuffer(depth);
      }
      this.target = this.renderer = null;
    }
  }
  window.MallFloorPicker = MallFloorPicker;
})();
