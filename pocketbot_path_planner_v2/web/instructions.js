// Playback, guidance and camera checks share the same robot transitions.
const compass = ['N', 'E', 'S', 'W'];
const labels = {N:'↑ North', E:'→ East', S:'↓ South', W:'← West'};

export function motion(robot, action, columns) {
  const {heading, node:from, id} = robot;
  const turn = action.action === 'left' ? -1 : action.action === 'right' ? 1 : 0;
  const facing = compass[(compass.indexOf(heading)+turn+4)%4];
  const delta = {N:-columns, E:1, S:columns, W:-1}[heading];
  const ahead = steps => 'n'+String(Number(from.slice(1))+delta*steps).padStart(2,'0');
  return {
    id, from, to:turn ? from : ahead(1), facing, turn,
    capTo:action.pushed_cap ? ahead(2) : null
  };
}

export function pocketbotSteps(robots, actions, columns) {
  const poses = new Map(robots.map(r=>[r.id,{...r}]));
  return actions.map(action=>{
    const robot=poses.get(action.robot_id);
    const step=motion(robot,action,columns);
    robot.node=step.to;
    robot.heading=step.facing;
    return step;
  });
}

export function instructions(state, actions, index, columns) {
  if (index >= actions.length) return null;
  const id = actions[index].robot_id;
  const robot = {...state.robots.find(r=>r.id===id)};
  const step = motion(robot,actions[index],columns);
  const {from,to,facing,turn,capTo} = step;
  const path = [];
  // Preview only this robot's uninterrupted turn. Other robots may change the
  // board before this robot can move again.
  for (let i=index; i<actions.length && actions[i].robot_id===id; i++) {
    const next=motion(robot,actions[i],columns);
    if (!next.turn) {
      path.push({from:next.from,to:next.to,preview:i!==index});
      if (next.capTo) path.push({from:next.to,to:next.capTo,preview:i!==index});
    }
    robot.node=next.to;
    robot.heading=next.facing;
  }
  if (turn) {
    return {...step,path,
      title:`Pocketbot ${id} · Turn ${turn<0?'left':'right'} 90° at ${from}`,
      detail:`Face ${labels[facing]}. Keep the caps still.`};
  }
  return {...step,path,
    title:`Pocketbot ${id} · ${from} → ${to} · ${labels[facing]}`,
    detail:capTo ? `Push the cap ${to} → ${capTo} in the same move. Pocketbot ${id} stops at ${to}.`
                 : 'Drive forward one node. Keep the caps still.'};
}

export function petoiInstruction(from, next) {
  const {node:to,heading:facing,event,capFrom,capTo}=next;
  const step={id:10,from,to,facing,event,capFrom,capTo,path:[]};
  if (event) {
    const action=event==='pick' ? 'Grip' : 'Release';
    step.path.push({from:to,to:capTo});
    step.title=`Petoi 10 · ${action} cap at ${capTo}`;
    step.detail=`Stay at ${to} facing ${labels[facing]}. Keep the cap visible at ${capTo}. The camera checks positions only.`;
  } else {
    step.path.push({from,to});
    if (capTo) step.path.push({from:capFrom,to:capTo});
    step.title=`Petoi 10 · ${from} → ${to} · Face ${labels[facing]}`;
    step.detail=capTo ? `Carry the cap ${capFrom} → ${capTo} with the gripper.` : 'Leave all caps in place.';
  }
  return step;
}

// Only use confirmed observations. A last-known position is useful on the map
// but cannot prove that the robot completed this step.
export function cameraCheck(step, robots, caps) {
  const robot=robots.find(r=>r.id===step.id);
  const name=step.id===10 ? 'Petoi 10' : `Pocketbot ${step.id}`;
  if (!robot?.node) return {match:false,message:`Looking for ${name}`};
  if (robot.node!==step.to) return {match:false,message:`Live · ${robot.node} · Need ${step.to}`};
  if (robot.heading!==step.facing) return {match:false,message:`At ${step.to} · Face ${labels[step.facing]}`};
  if (step.capTo) {
    const previous=step.id===10 ? step.capFrom : step.to;
    if (!caps.some(c=>c.node===step.capTo) || (previous && caps.some(c=>c.node===previous)))
      return {match:false,message:`Check cap at ${step.capTo}`};
  }
  return {match:true,message:step.event ? '✓ Positions match · Check gripper' : '✓ Live match'};
}

// Return polylines in the target view's coordinates for SVG or canvas.
export function guideLines(step, point, spacing) {
  if (!step) return [];
  const lines=[];
  function arrow(points,preview) {
    const [a,b]=points.slice(-2);
    const angle=Math.atan2(b.y-a.y,b.x-a.x);
    const wing=offset=>({x:b.x-spacing*.105*Math.cos(angle+offset),y:b.y-spacing*.105*Math.sin(angle+offset)});
    lines.push({points,preview},{points:[wing(-.55),b,wing(.55)],preview,head:true});
  }
  for (const {from,to,preview} of [...step.path].reverse()) {
    const a=point(from), b=point(to);
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    if (length<1) continue;
    const along=t=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
    const gap=Math.min(.29,spacing*.26/length);
    arrow([along(gap),along(1-gap)],preview);
  }
  if (step.turn) {
    const center=point(step.from);
    const end=(compass.indexOf(step.facing)-1)*Math.PI/2;
    const points=Array.from({length:21},(_,i)=>{
      const angle=end-step.turn*(1-i/20)*Math.PI/2;
      return {x:center.x+spacing*.38*Math.cos(angle),y:center.y+spacing*.38*Math.sin(angle)};
    });
    arrow(points,false);
  }
  return lines;
}
