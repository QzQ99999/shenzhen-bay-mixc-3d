/* Corner-angle weighted normals in model space. Input triangles wind outwards. */
(() => {
  "use strict";

  function smooth(parts, creaseDegrees = 35) {
    const positions = [], welded = new Map(), incident = [];
    const batches = parts.map(part => {
      const vertices = new Uint32Array(part.positions.length / 3);
      for (let i = 0; i < vertices.length; i++) {
        const p = part.positions.slice(i * 3, i * 3 + 3);
        const key = p.join(",");
        if (!welded.has(key)) {
          welded.set(key, positions.length);
          positions.push(p);
          incident.push([]);
        }
        vertices[i] = welded.get(key);
      }
      const faces = [];
      for (let i = 0; i < part.indices.length; i += 3) {
        const ids = [vertices[part.indices[i]], vertices[part.indices[i + 1]], vertices[part.indices[i + 2]]];
        const [a,b,c] = ids.map(id => positions[id]);
        const ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
        const vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
        const nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
        const length=Math.hypot(nx,ny,nz);
        if (!length) continue;
        const normal = [nx/length, ny/length, nz/length];
        faces.push({ids,normal});
        for (let k=0;k<3;k++) {
          const p=positions[ids[k]], u=positions[ids[(k+1)%3]], v=positions[ids[(k+2)%3]];
          const dot=(u[0]-p[0])*(v[0]-p[0])+(u[1]-p[1])*(v[1]-p[1])+(u[2]-p[2])*(v[2]-p[2]);
          incident[ids[k]].push({normal, weight:Math.atan2(length,dot)});
        }
      }
      return faces;
    });
    const cutoff = Math.cos(creaseDegrees * Math.PI / 180);
    return batches.map((faces, i) => {
      const xyz=[], normals=[], indices=[], emitted=new Map();
      for (const {ids,normal} of faces) {
        for (const id of ids) {
          let x=0, y=0, z=0;
          for (const {normal:n,weight} of incident[id]) {
            if (n[0]*normal[0]+n[1]*normal[1]+n[2]*normal[2] < cutoff) continue;
            x+=n[0]*weight; y+=n[1]*weight; z+=n[2]*weight;
          }
          const length=Math.hypot(x,y,z);
          const n=[Math.fround(x/length),Math.fround(y/length),Math.fround(z/length)];
          const key=id+"/"+n.join(",");
          if (!emitted.has(key)) {
            emitted.set(key,xyz.length/3);
            xyz.push(...positions[id]);
            normals.push(...n);
          }
          indices.push(emitted.get(key));
        }
      }
      return {...parts[i],positions:xyz,normals,indices};
    });
  }

  window.MallSurface = {smooth};
})();
