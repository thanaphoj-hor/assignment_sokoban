// The printed Pocketbot sheets in assets/robot-tags have a 3x3 payload,
// a white margin and a black frame. One means ink, read in the PNG orientation.
// Petoi uses the extra printed tag from tags.docx (image7) as logical ID 10.
const petoiTags = [[10, '111001000']];
const tags = [
  ...petoiTags,
  [20, '101100101'],
  [21, '010001110'],
  [22, '010111100'],
];

export function grayscale({width, height, data}) {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++)
    gray[i] = (data[i*4] + 2*data[i*4+1] + data[i*4+2]) >> 2;
  return {gray, width, height};
}

// Fit the white opening of the tag. The outer tabs can touch printed grid lines.
function decodeOpening(frame, pixels, count, threshold, codes) {
  const {width, height, gray} = frame;
  let bestArea = Infinity, basis;
  for (let deg = -45; deg < 45; deg += 3) {
    const c = Math.cos(deg*Math.PI/180), s = Math.sin(deg*Math.PI/180);
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let i = 0; i < count; i++) {
      const x = pixels[i] % width, y = Math.floor(pixels[i]/width);
      const u = c*x + s*y, v = c*y - s*x;
      left = Math.min(left,u); right = Math.max(right,u);
      top = Math.min(top,v); bottom = Math.max(bottom,v);
    }
    const w = right-left+1, h = bottom-top+1;
    if (w*h >= bestArea) continue;
    bestArea = w*h;
    basis = {c,s,w,h,u:(left+right)/2,v:(top+bottom)/2};
  }
  const {c,s,w,h,u,v} = basis;
  if (w/h < .68 || w/h > 1.47 || count/bestArea < .48 || count/bestArea > .95) return;
  const point = (a,b) => ({
    x:c*(u+a*w/5)-s*(v+b*h/5), y:s*(u+a*w/5)+c*(v+b*h/5)
  });
  let wrong = 0;
  const bits = [];
  for (let j=-3; j<=3; j++) for (let i=-3; i<=3; i++) {
    const p = point(i,j);
    const x = Math.round(p.x), y = Math.round(p.y);
    if (x<0 || y<0 || x>=width || y>=height) return;
    const ink = gray[y*width+x] < threshold;
    const ring = Math.max(Math.abs(i),Math.abs(j));
    if (ring < 2) bits.push(Number(ink));
    else if (ink !== (ring === 3)) wrong++;
  }
  if (wrong > 5) return;
  const corners = [point(-3.5,-3.5), point(3.5,-3.5), point(3.5,3.5), point(-3.5,3.5)];
  for (let turn=0; turn<4; turn++) {
    const match = codes.find(([,code]) => code === bits.join(''));
    if (match) {
      // The auxiliary Petoi print and ID 20 differ by only a few inner
      // cells. Check the distinct outer tabs as well, in decoded orientation.
      if (match[0]===10) {
        const sides=['001000001','000010111','001001110','000101100'];
        let errors=0;
        for (let side=0;side<4;side++) for (let k=0;k<9;k++) {
          if ((side%2) && (k===0 || k===8)) continue;
          let u=side%2 ? (side===1?4:-4) : k-4;
          let v=side%2 ? k-4 : (side===0?-4:4);
          for (let t=0;t<turn;t++) [u,v]=[-v,u];
          const p=point(u,v);
          const x=Math.round(p.x),y=Math.round(p.y);
          if (x<0 || x>=width || y<0 || y>=height) return;
          if ((gray[y*width+x]<threshold)!==(sides[side][k]==='1')) errors++;
        }
        if (errors>6) return;
      }
      return {id:match[0], kind:'Printed', corners};
    }
    // Rotate sampled bits counterclockwise, preserving the decoded front edge.
    bits.splice(0,9,...[2,5,8,1,4,7,0,3,6].map(i=>bits[i]));
    corners.push(corners.shift());
  }
}

export function printedTags(frame, petoiOnly=false) {
  const {gray,width,height} = frame;
  const seen = new Uint8Array(gray.length);
  const queue = new Int32Array(gray.length);
  const result = [];
  let dark=255, light=0;
  for (let i=0; i<gray.length; i+=7) {
    dark=Math.min(dark,gray[i]); light=Math.max(light,gray[i]);
  }
  if (light-dark < 65) return result;
  // The full webcam includes deep shadows off the sheet. Bias the
  // threshold toward the white paper so the thin black frame stays closed.
  const threshold = dark + (light-dark)*(petoiOnly ? .61 : .50);
  const offsets = [1,-1,width,-width];
  for (let start=0; start<gray.length; start++) {
    if (seen[start] || gray[start] < threshold) continue;
    let count=1, border=false;
    seen[start]=1;
    queue[0]=start;
    for (let head=0; head<count; head++) {
      const p=queue[head];
      if (p<width || p>=gray.length-width || p%width===0 || p%width===width-1) {
        border=true;
        continue;
      }
      for (const d of offsets) {
        const next=p+d;
        if (seen[next] || gray[next]<threshold) continue;
        seen[next]=1;
        queue[count++]=next;
      }
    }
    if (border || count<55 || count>gray.length*.02) continue;
    const tag=decodeOpening(frame,queue,count,threshold,petoiOnly ? petoiTags : tags);
    if (tag) result.push(tag);
  }
  return result;
}

// Look for circular rims close to junctions. Diagonal gradient directions
// distinguish a curved rim from the horizontal and vertical printed bars.
const rays = Array.from({length:48}, (_,i) => {
  const a=(i+.5)*Math.PI/24;
  return {x:Math.cos(a), y:Math.sin(a), quadrant:Math.floor(i/12)};
}).filter(r=>Math.min(Math.abs(r.x),Math.abs(r.y))>.25);

// Normalized junction centers from the two A3 print templates.
export function layout(field) {
  const left=field.rows===5 ? .042 : .101, top=field.rows===5 ? .068 : .030;
  return {left,top,dx:(1-2*left)/(field.columns-1),dy:(1-2*top)/(field.rows-1)};
}

export function detectCaps({gray,width,height},field,occupied,previous) {
  const gx=new Float32Array(gray.length), gy=new Float32Array(gray.length);
  for (let i=width+1; i<gray.length-width-1; i++) {
    const u=i-width,d=i+width;
    const x=gray[u+1]-gray[u-1]+2*(gray[i+1]-gray[i-1])+gray[d+1]-gray[d-1];
    const y=gray[d+1]-gray[u+1]+2*(gray[d]-gray[u])+gray[d-1]-gray[u-1];
    const m=Math.sqrt(x*x+y*y);
    if (m<40 || Math.min(Math.abs(x),Math.abs(y))<.22*m) continue;
    gx[i]=x/m; gy[i]=y/m;
  }
  const caps=[];
  const pitch=Math.min(width/field.columns,height/field.rows);
  const step=Math.max(1,Math.round(width/240));
  const {left,top,dx,dy}=layout(field);
  const search=Math.round(pitch*.23);
  const rings=[];
  for (let r=Math.round(width*.038); r<=width*.066; r+=step) {
    rings.push({r,samples:rays.map(({x,y,quadrant})=>({
      x,y,quadrant,offsets:[-step/2,0,step/2].map(delta=>
        Math.round(x*(r+delta))+width*Math.round(y*(r+delta)))
    }))});
  }
  for (const [index,node] of field.nodes.entries()) {
    if (occupied.has(node)) continue;
    const x0=Math.round(width*(left+index%field.columns*dx));
    const y0=Math.round(height*(top+Math.floor(index/field.columns)*dy));
    let best=null, score=0;
    for (const {r,samples} of rings) {
      for (let y=y0-search; y<=y0+search; y+=step) {
        for (let x=x0-search; x<=x0+search; x+=step) {
          if (x<r*.66 || x>=width-r*.66 || y<r*.66 || y>=height-r*.66) continue;
          const center=y*width+x;
          let hits=0, quadrants=0;
          for (const ray of samples) {
            if (x+ray.x*r<2 || x+ray.x*r>=width-2) continue;
            for (const offset of ray.offsets) {
              const i=center+offset;
              if (Math.abs(gx[i]*ray.x+gy[i]*ray.y)>.93) {
                hits++;
                quadrants |= 1<<ray.quadrant;
                break;
              }
            }
          }
          if (hits>score && quadrants===15) {
            score=hits;
            best={node, center:{x:x/width,y:y/height}, radius:r, sourceWidth:width};
          }
        }
      }
    }
    const last=previous.find(c=>c.node===node);
    if (score < rays.length*(last ? .36 : .44)) continue;
    if (last) {
      best.center.x=.75*last.center.x+.25*best.center.x;
      best.center.y=.75*last.center.y+.25*best.center.y;
      best.radius=.75*last.radius+.25*best.radius;
    }
    caps.push(best);
  }
  return caps;
}

// A brief miss at one node must not block updates to the rest of the board.
export class Tracks {
  items = new Map();
  update(detections, key, pose) {
    const current = new Map(detections.map(d=>[key(d),d]));
    for (const [id,item] of this.items) {
      if (current.has(id)) continue;
      item.hits=0;
      if (++item.misses>=3 || !item.value) this.items.delete(id);
    }
    for (const [id,d] of current) {
      const item = this.items.get(id) || {};
      const next = pose(d);
      item.hits = item.pending===next ? item.hits+1 : 1;
      item.pending=next;
      item.misses=0;
      if (item.hits>=2) item.value=d;
      this.items.set(id,item);
    }
    return Array.from(this.items.values(),item=>item.value).filter(Boolean);
  }
  // Exclude detections retained for display during a dropout or pose change.
  confirmed(key) { return this.items.get(key)?.hits >= 2; }
  clear() { this.items.clear(); }
}
