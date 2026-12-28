// Rebuild the four Filament models with node assets/terrarium/build-personal-swimmers.mjs.
// Coordinates, UVs and joint pivots follow PersonalSwimmer.swift (Y up, +Z forward).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const art = readFileSync(resolve(root,'shared/src/external-task-art.generated.ts'),'utf8');
const png = Buffer.from(art.match(/"gemini":\s*\{"png":"([^"]+)"/)[1],'base64');
const {sin,cos,PI,hypot} = Math;
const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
const sub = (a,b) => a.map((v,i)=>v-b[i]);
const unit = v => v.map(c=>c/hypot(...v));

function solid(kind) {
  const star = kind === 'gemini', clover = kind === 'pickle';
  const depth = star ? .19 : clover ? .32 : 1;
  const sides = star || clover ? 80 : 24, rings = star || clover ? 28 : 16;
  const points = [[0,0,depth]], faces = [];
  for(let j=1;j<rings;j++) {
    const lat = j*PI/rings, t = sin(lat);
    for(let i=0;i<sides;i++) {
      const a = i*2*PI/sides;
      const r = clover ? t*(.445-.068*cos(4*a)*t*t) : t;
      const xy = [cos(a),sin(a)].map(x=>star ? .54*t*x*Math.abs(x)**(1.78*Math.min(1,t*1.9)) : r*x);
      points.push([...xy,depth*cos(lat)]);
    }
  }
  points.push([0,0,-depth]);
  const index = (j,i)=>j===0 ? 0 : j===rings ? points.length-1 : 1+(j-1)*sides+i%sides;
  for(let j=0;j<rings;j++) for(let i=0;i<sides;i++) {
    const a=index(j,i), b=index(j+1,i), c=index(j+1,i+1), d=index(j,i+1);
    if(j<rings-1) faces.push([a,b,c]);
    if(j>0) faces.push([a,c,d]);
  }
  return {points,faces};
}

function cord() {
  const center = t=>[.86*(t-.5)+.177*sin(4*PI*t),.014-.158*cos(4*PI*t),.276+.028*sin(4*PI*t)];
  const points=[], faces=[];
  for(let i=0;i<=120;i++) {
    const t=i/120, tangent=unit(sub(center(t+.001),center(t-.001)));
    const n=unit(cross([0,0,1],tangent)), b=cross(tangent,n);
    for(let k=0;k<10;k++) {
      const a=k*2*PI/10;
      points.push(center(t).map((x,j)=>x+.028*(n[j]*cos(a)+b[j]*sin(a))));
      if(i<120) {
        const u=i*10+k, v=i*10+(k+1)%10;
        faces.push([u,v,u+10],[v,v+10,u+10]);
      }
    }
  }
  return {points,faces};
}

// The last digit of ** comes from the platform's math library, so a model built
// on macOS and one built on Linux differ by a few float bits. Compare numbers
// within a tolerance far below a visible change, and everything else exactly.
function sameModel(x,y) {
  const near=(a,b)=>typeof a==='number'&&typeof b==='number' ? Math.abs(a-b)<=1e-5
    : a&&b&&typeof a==='object'&&typeof b==='object' ? Object.keys(a).length===Object.keys(b).length
      && Object.keys(a).every(k=>k in b&&near(a[k],b[k])) : a===b;
  const open=file=>{
    const end=20+file.readUInt32LE(12), gltf=JSON.parse(file.toString('utf8',20,end)), bin=file.subarray(end+8);
    const floats=new Set(gltf.accessors.filter(a=>a.componentType===5126).map(a=>a.bufferView));
    return {gltf,views:gltf.bufferViews.map(({byteOffset,byteLength},i)=>{
      const bytes=Buffer.from(bin.subarray(byteOffset,byteOffset+byteLength));
      return floats.has(i) ? Array.from({length:byteLength/4},(_,j)=>bytes.readFloatLE(j*4)) : bytes.toString('base64');
    })};
  };
  return near(open(x),open(y));
}

function model(kind) {
  const scene={nodes:[]};
  const gltf={asset:{version:'2.0'},scene:0,scenes:[scene],nodes:[],meshes:[],materials:[],accessors:[],bufferViews:[]};
  const chunks=[];
  let offset=0;
  const pad=(b,value=0)=>Buffer.concat([b,Buffer.alloc((4-b.length%4)%4,value)]);
  function view(b) {
    const id=gltf.bufferViews.push({buffer:0,byteOffset:offset,byteLength:b.length})-1;
    const data=pad(b);
    chunks.push(data);
    offset+=data.length;
    return id;
  }
  function attr(array, type) {
    const index=type==='SCALAR';
    const bytes=index ? new Uint16Array(array) : new Float32Array(array.flat());
    if(!bytes.every(Number.isFinite)) throw Error(kind);
    const a={bufferView:view(Buffer.from(bytes.buffer)), componentType:index?5123:5126, count:array.length,type};
    if(type==='VEC3') {
      a.min=[0,1,2].map(i=>Math.min(...array.map(p=>p[i])));
      a.max=[0,1,2].map(i=>Math.max(...array.map(p=>p[i])));
    }
    return gltf.accessors.push(a)-1;
  }
  const ball=solid('sphere'), one=[1,1,1], dark=[.06,.09,.12], cream=[.94,.84,.69];
  function part(name,translation,scale,rgb,{points,faces}=ball) {
    const normals=points.map(()=>[0,0,0]);
    for(const f of faces) {
      const [a,b,c]=f.map(i=>points[i]);
      const n=cross(sub(b,a),sub(c,a));
      for(const i of f) normals[i]=normals[i].map((x,k)=>x+n[k]);
    }
    const attributes={POSITION:attr(points,'VEC3'),NORMAL:attr(normals.map(unit),'VEC3')};
    const pbr={baseColorFactor:[...rgb.map(c=>c**2.2),1],metallicFactor:0,roughnessFactor:.74};
    if(kind==='gemini') {
      attributes.TEXCOORD_0=attr(points.map(([x,y])=>[.5+x*.79,.5-y*.79]),'VEC2');
      gltf.images=[{bufferView:view(png),mimeType:'image/png'}];
      gltf.textures=[{source:0}];
      pbr.baseColorTexture={index:0};
      pbr.roughnessFactor=.36;
    }
    const material=gltf.materials.push({pbrMetallicRoughness:pbr})-1;
    const mesh=gltf.meshes.push({name,primitives:[{material,attributes,indices:attr(faces.flat(),'SCALAR')}]})-1;
    scene.nodes.push(gltf.nodes.push({name,mesh,translation,scale})-1);
  }
  if(kind==='gemini') part('joint_prism',[0,0,0],one,one,solid(kind));
  if(kind==='claude-duet') {
    part('sun',[0,.02,0],[.411,.411,.23],[.89,.45,.30]);
    part('joint_ribbon',[0,0,0],one,dark,cord());
  }
  if(kind==='muse'||kind==='pickle') {
    const muse=kind==='muse';
    if(muse) {
      part('hood',[0,.028,0],[.352,.427,.317],cream);
      part('hem',[0,-.235,0],[.398,.185,.35],cream);
      part('face',[0,.103,.247],[.23,.17,.094],[1,.91,.79]);
      part('beak',[0,.052,.341],[.061,.033,.04],[.94,.52,.24]);
    } else part('clover',[0,0,0],one,[.04,.88,.32],solid(kind));
    for(const side of [-1,1]) {
      const s=side<0?'L':'R';
      if(muse) part('joint_wing'+s,[side*.31,-.145,.08],[.086,.20,.115],cream);
      part('joint_eye'+s,muse?[side*.103,.118,.331]:[side*.128,.026,.306],
        muse?[.024,.037,.018]:[.058,.119,.039],dark);
    }
  }
  gltf.buffers=[{byteLength:offset}];
  const json=pad(Buffer.from(JSON.stringify(gltf)),32);
  const header=(...values)=>Buffer.from(new Uint32Array(values).buffer);
  const file=Buffer.concat([header(0x46546c67,2,28+json.length+offset,json.length,0x4e4f534a),json,
    header(offset,0x004e4942),...chunks]);
  const path=resolve(root,'android/app/src/main/assets/residents/'+kind+'.glb');
  if(process.argv.includes('--check')) {
    if(!sameModel(readFileSync(path),file)) throw Error('Regenerate '+kind);
  } else writeFileSync(path,file);
}
for(const kind of ['gemini','claude-duet','muse','pickle']) model(kind);
