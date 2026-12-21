import * as T from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';

function canvas(w, h) {
  return Object.assign(document.createElement('canvas'), {width: w, height: h});
}

function random(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function texture(w, h, draw, srgb = true) {
  const tile = canvas(w, h);
  draw(tile.getContext('2d'), w, h);
  const tex = new T.CanvasTexture(tile);
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const brushMap = () => texture(512, 128, (g, w, h) => {
  const rand = random(43);
  g.fillStyle = '#bababa';
  g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y++) {
    g.fillStyle = `rgba(${rand() > .48 ? '255,255,255' : '0,0,0'},${rand() * .18})`;
    g.fillRect(0, y, w, 1);
  }
}, false);

const floorMap = () => texture(256, 256, (g, w, h) => {
  const rand = random(136);
  const img = g.createImageData(w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = 180 + 48 * rand();
    img.data.set([n, n, n, 255], i);
  }
  g.putImageData(img, 0, 0);
}, false);

function mount(parent, geometry, material, x = 0, y = 0, z = 0) {
  const mesh = new T.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function group(parent, x = 0, y = 0, z = 0) {
  const root = new T.Group();
  root.position.set(x, y, z);
  parent.add(root);
  return root;
}

function box(parent, w, h, d, radius, material, x = 0, y = 0, z = 0) {
  return mount(parent, radius ? new RoundedBoxGeometry(w, h, d, 2, Math.min(radius, w/2, h/2, d/2)) : new T.BoxGeometry(w, h, d), material, x, y, z);
}

function cylinder(parent, r, h, material, x = 0, y = 0, z = 0, sides = 44) {
  return mount(parent, new T.CylinderGeometry(r, r, h, sides), material, x, y, z);
}

function face(parent, w, h, material, x = 0, y = 0, z = 0) {
  const sheet = mount(parent, new T.PlaneGeometry(w, h), material, x, y, z);
  sheet.rotation.x = -Math.PI / 2;
  return sheet;
}

const shadeTex = () => texture(128, 128, (g, w, h) => {
  const v = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
  v.addColorStop(0, '#070b08d8');
  v.addColorStop(.44, '#070b0890');
  v.addColorStop(.78, '#070b082a');
  v.addColorStop(1, '#070b0800');
  g.fillStyle = v;
  g.fillRect(0, 0, w, h);
});

function shadow(parent, map, x, z, w, h, opacity = .65) {
  return face(parent, w, h, new T.MeshBasicMaterial({
    map, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
  }), x, .012, z);
}

function trace(parent, points, material, y = .14, radius = .016) {
  const path = new T.CurvePath();
  for (let i = 1; i < points.length; i++) {
    const [a, b] = points.slice(i - 1, i + 1);
    path.add(new T.LineCurve3(new T.Vector3(a[0], y, a[1]), new T.Vector3(b[0], y, b[1])));
  }
  for (const seg of path.curves) {
    const mid = seg.v1.clone().lerp(seg.v2, .5);
    const dir = seg.v2.clone().sub(seg.v1);
    const piece = box(parent, radius * 2, radius * .6, dir.length() + radius * 1.2, radius * .26, material,
      mid.x, mid.y, mid.z);
    piece.rotation.y = Math.atan2(dir.x, dir.z);
  }
  return path;
}

function makeRoom(renderer, finish) {
  const room = new T.Scene();
  room.background = new T.Color(0x454c40);
  const panel = (a, b, z, power, rgb, xyz, rot) => {
    const material = new T.MeshBasicMaterial({color: new T.Color(...rgb).multiplyScalar(power)});
    const p = mount(room, new T.PlaneGeometry(a, b), material, ...xyz);
    p.rotation.set(...rot);
    if (z) p.lookAt(0, 0, 0);
  };
  panel(5, 8, true, finish === 'paper' ? 5 : 8, [1, .88, .68], [-4, 4, 1], [0, 0, 0]);
  panel(8, 2.6, true, 4, [.75, .85, .72], [4, 1, -4], [0, 0, 0]);
  panel(8, 6, true, 3.2, [1, .96, .88], [1, 7, -2], [0, 0, 0]);
  const generator = new T.PMREMGenerator(renderer);
  const map = generator.fromScene(room, 0);
  generator.dispose();
  room.traverse(node => { node.geometry?.dispose(); node.material?.dispose(); });
  return map;
}

const clamp = (n) => Math.min(1, Math.max(0, n));
const smooth = (n) => clamp(n) ** 2 * (3 - 2 * clamp(n));
const radians = (degrees) => degrees * Math.PI / 180;
const round = (g, w, h, d, r, m, x, y, z) => box(g, w, h, d, r, m, x, y, z);

function colorMaterials(art, brush) {
  const c = art.palette;
  const glazed = art.finish === 'glass';
  const matte = art.finish === 'paper' || art.finish === 'pixel';
  const material = (color, roughness, metalness, extra) => new T.MeshStandardMaterial({color, roughness, metalness, ...extra});
  return {
    body: material(c.body, matte ? .83 : .44, matte ? .07 : .49, {roughnessMap: brush}),
    metal: material(c.metal, matte ? .63 : .31, matte ? .30 : .84, {roughnessMap: brush}),
    paper: material(c.paper, .79, .02),
    accent: material(c.accent, .36, .35, {emissive: c.accent, emissiveIntensity: .22}),
    light: material(c.paper, .35, .05, {emissive: c.paper, emissiveIntensity: .35}),
    dark: material(c.ink, .69, .16),
    clear: material(c.paper, glazed ? .16 : .32, .34, {transparent: true, opacity: glazed ? .61 : .81, depthWrite: false}),
  };
}

function screw(g, m, x, y, z) {
  cylinder(g, .055, .020, m.metal, x, y, z, 16);
  box(g, .065, .008, .012, 0, m.dark, x, y+.012, z);
}

function plate(g, m, main) {
  round(g, 1.54, .14, 1.02, .055, m.dark, 0, .07);
  round(g, 1.51, .09, .99, .035, main, 0, .175);
  round(g, 1.29, .009, .80, .004, m.dark, 0, .225);
  round(g, 1.25, .014, .76, .006, main, 0, .231);
  for (const x of [-.53, .53]) screw(g, m, x, .242, -.27);
  for (let i = -2; i <= 2; i++) box(g, .037, .009, .101, 0, m.dark, i*.122, .246, .23);
}

function consoleProp(g, m, main) {
  round(g, 2.85, .25, 1.98, .100, m.dark, 0, .125);
  round(g, 2.88, .13, 2.01, .054, m.metal, 0, .261);
  round(g, 2.78, .07, 1.91, .028, main, 0, .346);
  round(g, 1.72, .036, 1.33, .016, m.dark, -.39, .398, -.04);
  for (let i = -3; i <= 3; i++) {
    box(g, .009, .005, 1.18, 0, m.body, -.39+i*.21, .421, -.04);
  }
  for (let i = -2; i <= 2; i++) box(g, 1.56, .005, .009, 0, m.body, -.39, .422, -.04+i*.22);
  for (let i = 0; i < 14; i++) {
    const h = .08 + .48 * Math.abs(Math.sin(i*.78) * Math.cos(i*.31));
    box(g, .058, .006, h, .002, m.accent, -.39+(i-6.5)*.104, .429, .08+h*.35);
  }
  round(g, .63, .12, .63, .05, m.dark, .85, .42, .29);
  round(g, .56, .105, .56, .043, m.metal, .85, .51, .29);
  cylinder(g, .085, .01, m.accent, .85, .568, .29, 24);
  for (const x of [-1.22, 1.22]) for (const z of [-.79,.79]) screw(g, m, x, .39, z);
}

function paperProp(g, m, main, book = false) {
  if (book) round(g, 1.57, .11, 2.02, .035, main, 0, .06);
  for (let j = 0; j < (book ? 6 : 3); j++) {
    round(g, 1.53, .022, 1.96, .009, m.paper, j*.014, (book ? .11 : .01)+j*.017, j*.009);
  }
  const top = book ? .233 : .062;
  box(g, 1.25, .004, .013, 0, m.metal, .05, top, -.61);
  for (let j = 0; j < 5; j++) {
    const width = 1.14 - (j % 3)*.16;
    box(g, width, .004, .012, 0, j===2 ? m.accent : m.dark, .08-(1.14-width)*.5, top, -.28+j*.162);
  }
  box(g, .23, .009, .17, .003, m.body, .50, top, .66);
}

function chip(g, m, main) {
  round(g, 1.27, .16, 1.27, .065, m.dark, 0, .09);
  round(g, 1.21, .06, 1.21, .027, main, 0, .198);
  round(g, .80, .025, .80, .011, m.metal, 0, .239);
  round(g, .73, .022, .73, .010, main, 0, .258);
  for (let n = -3; n <= 3; n++) {
    for (const k of [-1,1]) {
      box(g, .065, .026, .22, .012, m.metal, n*.15, .046, k*.68);
      box(g, .22, .026, .065, .012, m.metal, k*.68, .046, n*.15);
    }
  }
  for (const x of [-.49,.49]) for (const z of [-.49,.49]) screw(g, m, x, .23, z);
}

function microphone(g, m, main) {
  cylinder(g, .63, .12, m.dark, 0, .061);
  cylinder(g, .60, .06, m.metal, 0, .127);
  cylinder(g, .28, .93, main, 0, .61);
  cylinder(g, .293, .047, m.metal, 0, .98);
  cylinder(g, .298, .34, m.dark, 0, 1.15);
  mount(g, new T.SphereGeometry(.296, 36, 14, 0, Math.PI*2, 0, Math.PI/2), m.dark, 0, 1.306);
  for (let i = 0; i < 9; i++) {
    const h = 1.027 + i*.052;
    const radius = Math.sqrt(.297**2 - Math.max(0,h-1.306)**2);
    mount(g, new T.TorusGeometry(radius, .009, 5, 32), m.metal, 0, h).rotation.x = Math.PI/2;
  }
  for (let i = 0; i < 24; i++) {
    const phi = i*Math.PI/12;
    box(g, .010, .293, .010, .003, m.metal, Math.sin(phi)*.298, 1.173, Math.cos(phi)*.298);
  }
  mount(g, new T.SphereGeometry(.041, 16, 12), m.accent, 0, .66, .279);
}

function dial(g, m, main, lens = false) {
  cylinder(g, .69, .11, m.dark, 0, .06);
  cylinder(g, .62, .105, m.metal, 0, .155);
  for (let j=0; j<36; j++) {
    const a=j*Math.PI/18;
    box(g, .025, .073, .036, .008, m.dark, Math.sin(a)*.595, .16, Math.cos(a)*.595).rotation.y = a;
  }
  cylinder(g, .533, .089, main, 0, .233);
  cylinder(g, .403, .018, lens ? m.clear : m.dark, 0, .288);
  if (lens) mount(g, new T.SphereGeometry(.37, 42, 22), m.clear, 0, .268).scale.y = .28;
  else box(g, .037, .008, .26, .002, m.accent, 0, .304, -.24);
}

function meter(g, m, main, bars) {
  round(g, 1.87, .105, 1.11, .043, main, 0, .058);
  if (bars) {
    for (let i = 0; i < 23; i++) {
      const h = .065 + .76*Math.abs(Math.sin(i*.24)*Math.sin(i*.91));
      box(g, .046, .022, h, .007, i % 7 ? m.metal : m.accent, (i-11)*.073, .127, 0);
    }
  } else {
    for (const z of [-.27, .27]) {
      trace(g, [[-.8,z],[-.40,z],[-.13,z-.15],[.33,z-.15],[.55,z],[.82,z]], m.metal, .126, .020);
      for (const x of [-.77,.77]) cylinder(g, .065,.025,m.accent,x,.126,z);
    }
  }
}

function screen(g, m, main) {
  const panel = group(g,0,.22);
  panel.rotation.x = -.22;
  round(panel,2.44,.17,1.59,.071,m.dark);
  round(panel,2.37,.066,1.51,.030,main,0,.102);
  round(panel,2.19,.024,1.32,.011,m.dark,0,.147);
  for (let i=0; i<7; i++) {
    const w=1.22+.57*Math.abs(Math.cos(i*1.88));
    box(panel,w,.004,.018,0,i===4 ? m.accent : m.metal,-.91+w*.5,.164,(i-3)*.153);
  }
  round(g,1.86,.10,1.06,.044,m.metal,0,.05,.21);
}

function switchProp(g, m, main) {
  round(g, 1.43, .15, 1.12, .055, m.dark, 0, .078);
  round(g, 1.31, .082, 1.0, .037, m.metal, 0, .175);
  round(g, 1.03, .14, .75, .061, main, 0, .273);
  for (const x of [-.094,.094]) box(g, .061, .006, .266, .002, m.dark, x, .345, 0);
}

function crate(g, m, main) {
  round(g, 1.36, .77, 1.08, .047, main, 0, .386);
  for (const x of [-.59, .59]) {
    box(g, .083, .023, 1.10, .010, m.metal, x, .78, 0);
    for (const z of [-.551, .551]) box(g, .083, .766, .027, .009, m.metal, x,.406,z);
  }
}

function leaf(g, m, main) {
  const outline = new T.Shape();
  outline.moveTo(0, -.76);
  outline.bezierCurveTo(-.85,-.27,-.40,.49,.07,.75);
  outline.bezierCurveTo(.72,.42,.57,-.29,0,-.76);
  mount(g,new T.ExtrudeGeometry(outline, {depth:.027, bevelSize:.024, bevelThickness:.018, bevelSegments:3}),
    main, 0,.08).rotation.x = -Math.PI/2;
  trace(g, [[0,.64],[.055,.23],[.10,-.25],[.02,-.66]], m.metal, .144, .012);
  for (let i=0;i<4;i++) trace(g, [[.07,.4-i*.23], [(i%2 ? .30 : -.30), .24-i*.23]], m.metal, .14, .009);
}

function pencil(g, m, main) {
  mount(g, new T.CylinderGeometry(.09,.09,1.63,6), main, 0, .1).rotation.z = Math.PI/2;
  mount(g, new T.ConeGeometry(.087,.31,24), m.metal, .95,.1).rotation.z = -Math.PI/2;
  mount(g, new T.ConeGeometry(.039,.12,16), m.dark, 1.095,.1).rotation.z = -Math.PI/2;
}

function shape(part) {
  const [w,h,d] = part.size;
  switch (part.shape) {
    case 'cylinder': return new T.CylinderGeometry(.5,.5,1,36).scale(w,h,d);
    case 'cone': return new T.ConeGeometry(.5,1,36).scale(w,h,d);
    case 'sphere': return new T.SphereGeometry(.5,32,20).scale(w,h,d);
    case 'ring': return new T.TorusGeometry(.38,.12,14,40).rotateX(-Math.PI/2).scale(w,h*.55,d);
    default: return new RoundedBoxGeometry(w,h,d,2,Math.min(w,h,d,.18)*.24);
  }
}

const builders = {
  plate, console: consoleProp, paper: paperProp, book: (g,m,c) => paperProp(g,m,c,true), chip, microphone,
  lens: (g,m,c) => dial(g,m,c,true), dial, switch: switchProp, crate, leaf, pencil,
  screen, route: (g,m,c) => meter(g,m,c,false), wave: (g,m,c) => meter(g,m,c,true),
  block: (g,m,c) => round(g,1.28,.72,1.03,.095,c,0,.36),
  sphere: (g,m,c) => mount(g,new T.SphereGeometry(.58,48,28),c,0,.59),
  ring: (g,m,c) => mount(g,new T.TorusGeometry(.56,.10,16,56),c,0,.14).rotateX(-Math.PI/2),
  capsule: (g,m,c) => mount(g,new T.CapsuleGeometry(.32,.79,12,32),c,0,.34).rotateZ(Math.PI/2),
  column: (g,m,c) => cylinder(g,.46,1.57,c,0,.787),
  custom: (g,m,c,item) => item.parts.forEach(part => {
    mount(g,shape(part),m[part.material],...part.at).rotation.y = radians(part.yaw);
  }),
};

const angles = {'overhead':[.03,1,.18], 'three-quarter':[.52,.83,1.0], 'low':[.66,.39,1],
  'front':[.05,.50,1], 'side':[1,.61,.37]};
const sceneFov = 41;
const aspect = 9/16;
const halfVertical = Math.tan(radians(sceneFov/2));
const vector = (xyz) => new T.Vector3(...xyz);
const rootSize = (root) => new T.Box3().setFromObject(root);

function buildShot(art, shot, env, maps, materials, explain) {
  const scene = new T.Scene();
  const finish = art.finish;
  const p = art.palette;
  const bright = new T.Color(p.bg).getHSL({}).l > .53;
  scene.environment = env.texture;
  scene.environmentIntensity = finish === 'ink' ? .38 : .64;
  scene.background = new T.Color(p.bg);
  const ground = new T.MeshStandardMaterial({
    color: p.bg, roughness: finish === 'glass' ? .54 : .86, metalness: .12, roughnessMap: maps.floor,
    bumpMap: maps.floor, bumpScale: explain ? .0015 : .007,
  });
  face(scene,400,400,ground);
  const mainPower = finish === 'paper' ? 2.1 : 2.65;
  const main = new T.DirectionalLight(finish === 'glass' ? 0xffead8 : 0xffddb0, mainPower);
  const lightPosition = finish === 'ink' ? [-4.2,3.0,2.0] : [-3.6,6.5,3.2];
  main.position.set(...lightPosition);
  const rim = new T.DirectionalLight(finish === 'glass' ? 0xa3d4e8 : 0xe1f0dc, finish === 'ink' ? 2.4 : 1.58);
  rim.position.set(4.0, 2.3, -5.0);
  scene.add(main, rim, new T.HemisphereLight(0xffecd1, bright ? 0xba9883 : 0x29352f, finish === 'paper' ? 1.05 : .71));

  const objects = shot.objects.map(item => {
    const root = group(scene,...item.at);
    root.scale.setScalar(item.scale);
    root.rotation.y = radians(item.yaw);
    builders[item.type](root,materials,materials[item.material],item);
    const bbox = rootSize(root);
    const size = bbox.getSize(new T.Vector3());
    const contact = shadow(scene,maps.shade,item.at[0]+.10,item.at[2]+.19,
      size.x*1.64+.33,size.z*1.48+.29,bright ? .47 : .70);
    if (item.label) {
      const local = new T.Box3().setFromObject(root);
      const width = Math.min(bbox.max.x - bbox.min.x,1.70)*.88;
      const labelMap = texture(384,88,(ctx,w,h) => {
        ctx.font = '600 49px "PingFang SC", "Noto Sans CJK SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = ['paper','light','metal','clear'].includes(item.material) || ['paper','book'].includes(item.type) ? p.ink : p.paper;
        ctx.fillText(item.label,w/2,h/2,w-16);
      });
      const label = new T.MeshBasicMaterial({map:labelMap,transparent:true,depthWrite:false,toneMapped:false});
      label.userData.ownMap = true;
      if (['microphone','crate','column'].includes(item.type)) {
        mount(root,new T.PlaneGeometry(width/item.scale,width*.23/item.scale),label,0,
          size.y*.45/item.scale,(bbox.max.z-item.at[2])/item.scale+.018);
      } else {
        face(root,width/item.scale,width*.23/item.scale,label,0,(local.max.y-item.at[1])/item.scale+.018,
          ['paper','book'].includes(item.type) ? -.74 : 0);
      }
    }
    return {root,bbox,size,contact,item};
  });
  const action = shot.action;
  const hero = objects[shot.focus];
  const active = objects[action.object];
  const shader = new T.MeshBasicMaterial({color:p.accent,transparent:true,opacity:0,depthWrite:false});
  const scan = box(scene,1,.018,.04,.006,shader);
  const center = hero.bbox.getCenter(new T.Vector3());
  const bounds = new T.Box3();
  for (const object of shot.scale === 'wide' ? objects : [hero]) bounds.union(object.bbox);
  if (shot.scale === 'medium') {
    const adjacent = objects.find(object => object !== hero &&
      object.bbox.getCenter(new T.Vector3()).distanceTo(center) < Math.max(2.35,hero.size.length()*.68));
    if (adjacent) bounds.union(adjacent.bbox);
  }
  const target = bounds.getCenter(new T.Vector3());
  const camera = new T.PerspectiveCamera(sceneFov,aspect,.04,150);
  const axis = vector(angles[shot.view]).normalize();
  const fitScale = (explain ? {tight:1.10, medium:1.15, wide:1.24} : {tight:.86, medium:.94, wide:1.13})[shot.scale];
  camera.position.copy(target).add(axis);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  const cameraRight = new T.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
  const cameraUp = new T.Vector3().setFromMatrixColumn(camera.matrixWorld,1);
  const corners = [];
  for (const x of [bounds.min.x,bounds.max.x]) for (const y of [bounds.min.y,bounds.max.y]) {
    for (const z of [bounds.min.z,bounds.max.z]) corners.push(new T.Vector3(x,y,z).sub(target));
  }
  const distance = Math.max(2.0,...corners.map(delta => delta.dot(axis) + fitScale * Math.max(
    Math.abs(delta.dot(cameraRight))/(halfVertical*aspect),Math.abs(delta.dot(cameraUp))/halfVertical,
  )));

  function paint(renderer, fraction, measureHost) {
    const progress = smooth((fraction-action.at)/action.length);
    const impulse = Math.sin(Math.PI*progress);
    const motion = active.root;
    motion.position.set(...active.item.at);
    motion.rotation.set(0,radians(active.item.yaw),0);
    motion.scale.setScalar(active.item.scale);
    scan.visible = false;
    switch (action.type) {
      case 'slide':
        motion.position.addScaledVector(vector(action.vector),1-progress);
        break;
      case 'place':
        motion.position.y += (1-progress)*Math.max(.56,Math.abs(action.vector[1]));
        motion.position.x += (1-progress)*action.vector[0]*.35;
        break;
      case 'turn':
        motion.rotation.y += (action.vector[0] < 0 ? -1 : 1)*radians(112)*progress;
        break;
      case 'press':
        motion.position.y -= impulse*Math.min(.18,active.size.y*.42);
        motion.scale.y *= 1-.20*impulse;
        break;
      case 'flip':
        motion.rotation.x = -Math.PI*progress;
        motion.position.y += active.size.z*.55*impulse + active.size.y*progress;
        break;
      case 'grow':
        motion.scale.y *= .16+.84*progress;
        break;
      case 'scan':
      case 'pulse':
        scan.visible = impulse > .01;
        scan.scale.set(active.size.x*.97,1,action.type === 'pulse' ? 3 : 1);
        scan.position.copy(motion.position);
        scan.position.y += active.size.y+.055;
        scan.position.z += (progress-.5)*active.size.z;
        shader.opacity = .80*impulse;
        main.intensity = mainPower+impulse*.9;
        break;
    }
    active.contact.position.x = motion.position.x+.10;
    active.contact.position.z = motion.position.z+.19;
    const travel = smooth(fraction);
    const pan = shot.move === 'truck' ? (travel-.5)*distance*.23 : 0;
    const yaw = shot.move === 'orbit' ? (travel-.5)*.63 : 0;
    const zoom = shot.move === 'push' ? 1.14-travel*.24 : shot.move === 'pull' ? .84+travel*.24 : 1;
    camera.position.copy(axis).applyAxisAngle(new T.Vector3(0,1,0),yaw).multiplyScalar(distance*zoom)
      .add(target).addScaledVector(cameraRight,pan);
    camera.position.y = Math.max(camera.position.y,.35);
    camera.lookAt(target.clone().addScaledVector(cameraRight,pan*.34));
    camera.setViewOffset(1080,1920,0,explain ? 95 : 120,1080,1920);
    renderer.render(scene,camera);
    if (measureHost) {
      const viewport = new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      return [...new Set([hero, active])].map(({root}) => {
        const bounds = new T.Box3().setFromObject(root).applyMatrix4(viewport);
        const {min, max} = bounds;
        return [(1 + min.x) * 540, (1 - max.y) * 960, (max.x - min.x) * 540, (max.y - min.y) * 960];
      });
    }
  }

  return {scene,paint};
}

function releaseScene(scene, keep) {
  const geometry = new Set();
  const material = new Set();
  scene.traverse(node => {
    if (node.geometry) geometry.add(node.geometry);
    if (node.material && !keep.has(node.material)) material.add(node.material);
  });
  for (const item of geometry) item.dispose();
  for (const item of material) {
    if (item.userData.ownMap) item.map?.dispose();
    item.dispose();
  }
}

export function createStage(canvas, art, explain = false) {
  const renderer = new T.WebGLRenderer({canvas,antialias:true,preserveDrawingBuffer:true});
  // Render at composition resolution even when the player itself is scaled down.
  renderer.setSize(1080,1920,false);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = art.finish === 'ink' ? .91 : 1.06;
  const env = makeRoom(renderer,art.finish);
  const maps = {brush:brushMap(),floor:floorMap(),shade:shadeTex()};
  maps.floor.wrapS = maps.floor.wrapT = T.RepeatWrapping;
  maps.floor.repeat.set(54,54);
  const materials = colorMaterials(art,maps.brush);
  const keep = new Set(Object.values(materials));
  let current, shot;
  return {
    draw(next, fraction, measureHost = false) {
      if (next !== shot) {
        if (current) releaseScene(current.scene,keep);
        current = buildShot(art,next,env,maps,materials,explain);
        shot = next;
      }
      return current.paint(renderer, fraction, measureHost);
    },
    dispose() {
      if (current) releaseScene(current.scene,keep);
      for (const material of keep) material.dispose();
      for (const map of Object.values(maps)) map.dispose();
      env.dispose();
      renderer.dispose();
    },
  };
}
