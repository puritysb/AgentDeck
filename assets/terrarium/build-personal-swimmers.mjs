// Rebuild the four Filament models with node assets/terrarium/build-personal-swimmers.mjs.
// Coordinates, UVs, token colours and joint pivots follow PersonalSwimmer.swift (Y up, +Z forward).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const art = readFileSync(resolve(root,'shared/src/external-task-art.generated.ts'),'utf8');
const tokens = readFileSync(resolve(root,'design/tokens.css'),'utf8');
const png = Buffer.from(art.match(/"gemini":\s*\{"png":"([^"]+)"/)[1],'base64');
const {sin,cos,PI,hypot,abs,min,pow} = Math;
const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
const sub = (a,b) => a.map((v,i)=>v-b[i]);
const unit = v => { const l = hypot(...v) || 1; return v.map(c=>c/l); };
const tokenRgb = name => {
  const hex = tokens.match(new RegExp('--' + name + ':\\s*#([0-9a-fA-F]{6})'))[1];
  return [0,2,4].map(i => parseInt(hex.slice(i,i+2), 16) / 255);
};

function sphere() {
  const sides = 24, rings = 16;
  const points = [[0,0,1]], faces = [];
  for(let j=1;j<rings;j++) {
    const lat = j*PI/rings, t = sin(lat), z = cos(lat);
    for(let i=0;i<sides;i++) { const a = i*2*PI/sides; points.push([t*cos(a), t*sin(a), z]); }
  }
  points.push([0,0,-1]);
  const index = (j,i)=>j===0 ? 0 : j===rings ? points.length-1 : 1+(j-1)*sides+i%sides;
  for(let j=0;j<rings;j++) for(let i=0;i<sides;i++) {
    const a=index(j,i), b=index(j+1,i), c=index(j+1,i+1), d=index(j,i+1);
    if(j<rings-1) faces.push([a,b,c]);
    if(j>0) faces.push([a,c,d]);
  }
  return {points,faces};
}

// Sculpted faceted 4-point sea-glass star (Gemini) or 4-leaf sea-clover (Pickle).
function sculptedVolume(kind) {
  const star = kind === 'gemini';
  const depth = star ? .175 : .185;
  const sides = 80, rings = 28;
  const points = [[0,0,depth]], faces = [];
  for(let j=1;j<rings;j++) {
    const lat = j*PI/rings, t = sin(lat), cz = cos(lat);
    for(let i=0;i<sides;i++) {
      const a = i*2*PI/sides, c = cos(a), s = sin(a);
      if(star) {
        const p = 1.68 * min(1, t * 1.95);
        const x = c * abs(c)**p, y = s * abs(s)**p;
        // Subtle star-arm ridge catches underwater light like cut sea-glass.
        const ridge = 1 + .14 * cos(4*a) * t * abs(cz);
        points.push([.51 * t * x, .51 * t * y, depth * cz * ridge]);
      } else {
        // Distinct 4-leaf marine clover with soft beveled face and gentle centre dimple.
        const r = t * (.415 - .095 * cos(4*a) * t * t);
        const dimple = .92 + .08 * t;
        points.push([r * c, r * s, depth * cz * dimple]);
      }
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

// Beveled satin coral medallion for Claude Duet (restrained flat-bevel profile).
function bevelDisc() {
  const radius = .415, depth = .16, sides = 64, rings = 24;
  const points = [[0,0,depth]], faces = [];
  for(let j=1;j<rings;j++) {
    const lat = j*PI/rings, s = sin(lat), c = cos(lat);
    // Superellipse profile gives a calm flat-convex face and soft rim bevel.
    const r = radius * pow(abs(s), .72);
    const z = depth * Math.sign(c) * pow(abs(c), .72);
    for(let i=0;i<sides;i++) { const a = i*2*PI/sides; points.push([r*cos(a), r*sin(a), z]); }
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

// Flush interwoven double-loop ribbon wrapped cleanly across the sculpted Duet disc.
function cord() {
  const center = t=>[.78*(t-.5)+.165*sin(4*PI*t),.012-.146*cos(4*PI*t),.156+.018*sin(4*PI*t)];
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

// Continuous sculpted hooded sea-owl cloak with scalloped aquatic mantle hem (Muse).
function museCloak() {
  const sides = 48, rings = 30;
  const topY = .41, botY = -.36;
  const points = [[0,topY,0]], faces = [];
  for(let j=1;j<rings;j++) {
    const v = j/rings; // 0 = crown, 1 = mantle base
    const y = topY + (botY - topY) * v;
    // Rounded hood crown -> tucked neck -> softly flared scalloped sea-cloak hem.
    const crown = sin(min(1, v * 2.15) * PI / 2);
    const flare = v > .55 ? (v - .55) / .45 : 0;
    const baseR = (.295 * crown + .075 * flare) * (v > .86 ? cos((v - .86) / .14 * PI / 2) : 1);
    const scallop = .026 * flare * flare;
    const zScale = .84;
    for(let i=0;i<sides;i++) {
      const a = i*2*PI/sides;
      const r = baseR + scallop * cos(6 * a);
      points.push([r * cos(a), y, r * zScale * sin(a)]);
    }
  }
  points.push([0,botY,0]);
  const index = (j,i)=>j===0 ? 0 : j===rings ? points.length-1 : 1+(j-1)*sides+i%sides;
  for(let j=0;j<rings;j++) for(let i=0;i<sides;i++) {
    const a=index(j,i), b=index(j+1,i), c=index(j+1,i+1), d=index(j,i+1);
    if(j<rings-1) faces.push([a,b,c]);
    if(j>0) faces.push([a,c,d]);
  }
  return {points,faces};
}

// Sculpted swept-back tapered cloak-fin wing for Muse (side = -1 or +1).
function museWing(side) {
  const sides = 18, rings = 14;
  const points = [[0,.14,0]], faces = [];
  for(let j=1;j<rings;j++) {
    const v = j/rings; // 0 = shoulder, 1 = tapered fin tip
    const envelope = sin(v * PI);
    const y = .14 - .34 * v;
    const xOff = side * (.045 * sin(v * PI * .85) + .02 * v * v);
    const zOff = -.055 * v * v;
    const rx = .068 * envelope, rz = .092 * envelope;
    for(let i=0;i<sides;i++) {
      const a = i*2*PI/sides;
      points.push([xOff + rx * cos(a), y, zOff + rz * sin(a)]);
    }
  }
  points.push([side*.065,-.20,-.055]);
  const index = (j,i)=>j===0 ? 0 : j===rings ? points.length-1 : 1+(j-1)*sides+i%sides;
  for(let j=0;j<rings;j++) for(let i=0;i<sides;i++) {
    const a=index(j,i), b=index(j+1,i), c=index(j+1,i+1), d=index(j,i+1);
    if(j<rings-1) faces.push([a,b,c]);
    if(j>0) faces.push([a,c,d]);
  }
  return {points,faces};
}

// Tiny curved marine kelp stem-tuft at Pickle's base.
function kelpTuft() {
  const sides = 14, rings = 10;
  const points = [[0,0,0]], faces = [];
  for(let j=1;j<rings;j++) {
    const v = j/rings;
    const env = sin(v * PI);
    const y = -.14 * v;
    const x = .028 * sin(v * PI * .9);
    const rx = .036 * env, rz = .024 * env;
    for(let i=0;i<sides;i++) { const a = i*2*PI/sides; points.push([x + rx*cos(a), y, rz*sin(a)]); }
  }
  points.push([.02,-.14,0]);
  const index = (j,i)=>j===0 ? 0 : j===rings ? points.length-1 : 1+(j-1)*sides+i%sides;
  for(let j=0;j<rings;j++) for(let i=0;i<sides;i++) {
    const a=index(j,i), b=index(j+1,i), c=index(j+1,i+1), d=index(j,i+1);
    if(j<rings-1) faces.push([a,b,c]);
    if(j>0) faces.push([a,c,d]);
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
  const ball=sphere(), one=[1,1,1];
  const ink=tokenRgb('ink-900'), sand=tokenRgb('tide-200'), faceCream=tokenRgb('tide-50');
  const coral=tokenRgb('coral-500'), terracotta=tokenRgb('brand-claude-code');
  const jade=tokenRgb('ui-ok'), kelp=tokenRgb('kelp-500');
  function part(name,translation,scale,rgb,geom=ball,roughness=.62) {
    const {points,faces} = geom;
    const normals=points.map(()=>[0,0,0]);
    for(const f of faces) {
      const [a,b,c]=f.map(i=>points[i]);
      const n=cross(sub(b,a),sub(c,a));
      for(const i of f) normals[i]=normals[i].map((x,k)=>x+n[k]);
    }
    const attributes={POSITION:attr(points,'VEC3'),NORMAL:attr(normals.map(unit),'VEC3')};
    const pbr={baseColorFactor:[...rgb.map(c=>c**2.2),1],metallicFactor:0,roughnessFactor:roughness};
    if(kind==='gemini') {
      attributes.TEXCOORD_0=attr(points.map(([x,y])=>[.5+x*.84,.5-y*.84]),'VEC2');
      gltf.images=[{bufferView:view(png),mimeType:'image/png'}];
      gltf.textures=[{source:0}];
      pbr.baseColorTexture={index:0};
      pbr.roughnessFactor=.42;
    }
    const material=gltf.materials.push({pbrMetallicRoughness:pbr})-1;
    const mesh=gltf.meshes.push({name,primitives:[{material,attributes,indices:attr(faces.flat(),'SCALAR')}]})-1;
    scene.nodes.push(gltf.nodes.push({name,mesh,translation,scale})-1);
  }
  if(kind==='gemini') part('joint_prism',[0,0,0],one,one,sculptedVolume('gemini'),.42);
  if(kind==='claude-duet') {
    part('sun',[0,.01,0],one,terracotta,bevelDisc(),.56);
    part('joint_ribbon',[0,0,0],one,ink,cord(),.50);
  }
  if(kind==='muse') {
    part('hood',[0,0,0],one,sand,museCloak(),.66);
    part('face',[0,.115,.192],[.195,.148,.082],faceCream,ball,.62);
    part('beak',[0,.052,.274],[.042,.028,.044],coral,ball,.58);
    for(const side of [-1,1]) {
      const s=side<0?'L':'R';
      part('joint_wing'+s,[side*.265,-.03,.02],one,sand,museWing(side),.66);
      part('joint_eye'+s,[side*.086,.126,.268],[.023,.035,.017],ink,ball,.40);
    }
  }
  if(kind==='pickle') {
    part('clover',[0,0,0],one,jade,sculptedVolume('pickle'),.58);
    part('stem',[0,-.335,-.015],one,kelp,kelpTuft(),.62);
    for(const side of [-1,1]) {
      const s=side<0?'L':'R';
      part('joint_eye'+s,[side*.112,.028,.172],[.044,.088,.030],ink,ball,.40);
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
