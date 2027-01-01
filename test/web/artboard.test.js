import { test, expect } from "bun:test";
import { astHash, decodeAst, encodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { createArtboardOverlay, projection, chooseLive, splitPaint, designTokens, handshake, validLayout, foregroundDpr } from "../../web/adapters/dom/artboard-overlay.js";
import { createSession } from "../../web/core/session.js";
import { browserClock } from "../../web/adapters/clock/browser.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { makeElement } from "../../packages/core/model.js";
import { createTextWriter, editText } from "../../web/adapters/dom/artboard-edit.js";
import { emitHtmlCss } from "../../packages/core/ui-ast-emit.js";

test("AST integrity, prefix, UTF-8, JSON and schema are mandatory", async () => {
  const bytes = s => new TextEncoder().encode(s);
  await expect(decodeAst("a".repeat(64), bytes(""))).rejects.toThrow("hash");
  for (const [data, error] of [[bytes("{}"), "prefix"], [bytes("PLAST1\0{"), SyntaxError],
    [new Uint8Array([...bytes("PLAST1\0"),255]), TypeError], [bytes("PLAST1\0{}"), "Invalid UI-AST"]])
    await expect(decodeAst(await astHash(data), data)).rejects.toThrow(error);
});


test("handshake binds exactly once to the mounted window and nonce", () => {
  let calls = 0;
  const source = { postMessage(_, target, ports) { calls++; ports[0].close(); } };
  const receive = handshake({contentWindow:source}, "secret", port => port.close());
  receive({source:{}, data:{nonce:"secret"}});
  receive({source, data:{nonce:"wrong"}});
  expect(calls).toBe(0);
  for (let i=0;i<2;i++) receive({source, data:{nonce:"secret"}});
  expect(calls).toBe(1);
});

test("centre rotation and inverse projection at negative pans", () => {
  for (const scale of [.1,.28,.35,1,2,8]) for (const angle of [0,.43,-1,Math.PI]) {
    const g = projection({x:10,y:20,width:300,height:200,angle},{x:-400,y:-232,scale});
    const p = {x:7.21,y:86.99}, q = g.design(g.screen(p));
    expect(Math.hypot(p.x-q.x,p.y-q.y)).toBeLessThan(1e-6);
    expect(g.screen({x:150,y:100}).x).toBeCloseTo(-240*scale,7);
  }
  expect(foregroundDpr(1440,900,2,false)).toBe(2);
});

test("token validation and layout shape", () => {
  expect(designTokens({designMd:"abc", "--nested":{}, "--bad":"url(https://x)", "--ok":"#abc"})).toEqual({"--ok":"#abc"});
  const row = {nodeId:"r",parentId:null,type:"text",isText:true,rect:{x:0,y:0,width:20,height:10}};
  expect(validLayout([row])).toBe(true);
  for (const patch of [{parentId:"missing"},{link:42},{rect:{}},{isText:false}]) expect(validLayout([{...row,...patch}])).toBe(false);
});

function fixture() {
  const els = Array.from({length:20}, (_,i) => ({type:"image",id:String(i),x:50*i,y:0,width:40,height:40,
    customData:{artboard:{kind:"ui-ast-v1",rev:1,width:40,height:40,astSha256:"a".repeat(64)}}}));
  const board = {doc:{get:id=>els[+id]},size:{w:1000,h:100},view:{scale:1,x:0,y:0},sel:new Set(["0"])};
  return {els,board,items:els.map(el=>({t:"image",id:el.id}))};
}
test("LOD thresholds, focus then selection then distance, motion and blend fallback", () => {
  const {board,items} = fixture();
  const pick = (prior=[],coarse=false) => chooseLive(board,items,new Set(prior),"1",coarse).map(c=>c.el.id);
  expect(pick()).toEqual(["1","0","10","9"]);
  expect(pick([],true)).toEqual(["1","0"]);
  board.view.scale=.35;
  let prior = pick();
  for (const scale of [.31,.28,.34]) {
    board.view.scale=scale;
    expect(pick(prior)).toEqual(prior);
    expect(pick()).toEqual([]);
  }
  board.view.scale=.279;
  expect(pick(prior)).toEqual([]);
  board.view.scale=1;
  board.g={kind:"resize"};
  expect(pick()).not.toContain("0");
  board.play={};
  expect(pick()).toEqual([]);
  board.play=null;
  items.push({blendMode:"multiply"});
  expect(pick()).toEqual([]);
});
test("intervening overlap demotes lower priority and split preserves all remaining paint", () => {
  const {board,items,els}=fixture();
  items.length=3;
  els[1].customData=null;
  els[1].x=100;
  expect(chooseLive(board,items,new Set(),"2",false).map(c=>c.el.id)).toEqual(["2"]);
  const list=["under","live","shape","live2","poster","notes","handles","guides","laser"];
  expect(splitPaint(list,new Set([1,3]))).toEqual({background:["under"],foreground:["shape","poster","notes","handles","guides","laser"]});
  expect(splitPaint(list,new Set()).background).toBe(list);
});


test("a viewer session with twenty artboards mounts and fetches none", () => {
  const room = localRoom({users:{t:{user:"reader",role:"viewer"}}});
  const s = createSession({join:room.join,token:"t",board:"b1",clock:browserClock()});
  room.settle();
  const {els,items}=fixture();
  s.eds.board.doc.apply({elements:els});
  let requests=0, frames=0;
  s.fetchAstBytes = () => { requests++; };
  const overlay=createArtboardOverlay({append(){}},s,()=>{},{
    createElement(tag) { if (tag==="iframe") frames++; return {style:{}}; }
  });
  expect(s.roleSeen).toBe("viewer");
  expect(s.eds.board.doc.live()).toHaveLength(20);
  expect(overlay.sync(items,false).foreground).toBeNull();
  expect(overlay.nodeRectOf("board","1","root")).toBeNull();
  expect([requests,frames]).toEqual([0,0]);
  s.connection.close();
});


const base = {schema:"ui-ast-v1",width:540,height:320,rootId:"root",components:{}, nodes:{
  root:{id:"root",type:"artboard",orderKey:"a0",parentId:null},
  a:{id:"a",type:"text",orderKey:"a0",parentId:"root",text:"one"},
  b:{id:"b",type:"text",orderKey:"a1",parentId:"root",text:"two"},
}};
async function writingRoom() {
  const room = localRoom({users:{ada:{user:"ada",role:"owner"},bo:{user:"bo",role:"editor"}}});
  const bytes = encodeAst(base), hash = await astHash(bytes);
  const blobs = new Map([[hash,bytes]]), ops=[], errors=[];
  const held = [];
  let delay = false;
  const users=["ada","bo"].map(token => {
    const join=()=>{
      const t=room.join(), send=t.send;
      t.send=m=>{
        if (m.t==="op") ops.push({
          size:new TextEncoder().encode(JSON.stringify(m)).length,
          uploaded:blobs.has(m.op.elements[0].customData.artboard.astSha256),
        });
        if (delay && token==="ada" && m.t==="op") held.push(()=>send(m));
        else send(m);
      };
      return t;
    };
    const s=createSession({join,token,client:token,board:"b1",clock:browserClock()});
    s.fetchAstBytes=async key=>blobs.get(key);
    s.uploadBlob=async (key,b)=>{ blobs.set(key,b); return true; };
    return s;
  });
  room.settle();
  const el=makeElement("image",{width:540,height:320,fileId:"a".repeat(40)});
  el.customData.artboard={kind:"ui-ast-v1",width:540,height:320,rev:0,astSha256:hash};
  users[0].act("board", ed=>ed.transact(tx=>tx.add(el)));
  room.settle();
  const writers=users.map(s=>createTextWriter(s,(_,e)=>errors.push(e)));
  const draft={id:el.id,base,hash,nodeId:"a",text:"edited one"};
  return {room,users,writers,draft,el,blobs,errors,ops,bytes,
    pause:()=>{ delay=true; }, resume:()=>{ delay=false; for(const send of held.splice(0)) send(); }};
}

for (const kind of ["move","resize","rotate"]) for (const author of [0,1]) {
  test(`${kind} keeps ${author ? "remote" : "local"} text through previews, commit and undo`, async () => {
    const {room,users,writers,draft,el,errors}=await writingRoom();
    const ed=users[0].eds.board;
    ed.select([el.id]);
    const start=kind==="move" ? ed.toScreen({x:270,y:160}) : ed.handles().find(h=>h.kind===kind);
    const at=n=>({x:start.x+n,y:start.y+n});
    ed.pointerDown(start);
    ed.pointerMove(at(10));
    ed.pointerMove(at(20));
    expect(ed.g.kind).toBe(kind);
    await writers[author](draft);
    room.settle();
    const saved=users[author].connection.element("board",el.id).customData.artboard;
    expect(saved.rev).toBe(1);
    expect(users[1].connection.element("board",el.id).x).toBe(el.x);
    ed.pointerMove(at(40));
    expect(ed.doc.get(el.id).customData.artboard).toEqual(saved);
    ed.pointerUp(at(40));
    room.settle();
    const key={move:"x",resize:"width",rotate:"angle"}[kind];
    for(const s of users) {
      const item=s.eds.board.doc.get(el.id);
      expect(item[key]).not.toBe(el[key]);
      expect(item.customData.artboard).toEqual(saved);
    }
    ed.undo();
    room.settle();
    await Bun.sleep(10);
    room.settle();
    for(const s of users) {
      const item=s.eds.board.doc.get(el.id);
      expect(item[key]).toBe(el[key]);
      expect(item.customData.artboard).toEqual(saved);
      s.connection.close();
    }
    expect(errors).toEqual([]);
  });
}

test("delayed geometry carrying a stale pointer keeps both changes, and text undo still works", async () => {
  const {room,users,writers,draft,el,blobs,errors,pause,resume}=await writingRoom();
  pause();
  for(const x of [40,80]) users[0].act("board",ed=>ed.transact(tx=>{tx.get(el.id).x=x;}));
  await writers[1](draft);
  room.settle();
  await Bun.sleep(5);
  resume();
  for(let i=0;i<10;i++){ room.settle(); await Bun.sleep(5); }
  for(const s of users) {
    const item=s.eds.board.doc.get(el.id);
    const hash=item.customData.artboard.astSha256;
    expect(item.x).toBe(80);
    expect((await decodeAst(hash,blobs.get(hash))).nodes.a.text).toBe(draft.text);
  }
  users[1].eds.board.undo();
  room.settle();
  await Bun.sleep(10);
  room.settle();
  for(const s of users) {
    const item=s.eds.board.doc.get(el.id);
    expect(item.x).toBe(80);
    expect(item.customData.artboard.astSha256).toBe(draft.hash);
    s.connection.close();
  }
  expect(errors).toEqual([]);
});

for (const batched of [false,true]) {
  test(`a deliberate text restoration survives ${batched ? "batched delivery" : "an acknowledged save"}`, async () => {
    const {room,users,writers,draft,el,blobs,errors,ops}=await writingRoom();
    const pointer=s=>s.eds.board.doc.get(el.id).customData.artboard;
    await writers[0](draft);
    if (batched) {
      // Only Bo receives the first edit. Ada will receive both entries together.
      room.deliverUp();
      expect(room.step(()=>0.99)).toBe(true);
      expect(users[0].pending).toBe(1);
    } else {
      room.settle();
      await Bun.sleep(5);
      expect(users[0].pending).toBe(0);
    }
    const hash=pointer(users[1]).astSha256;
    const current=await decodeAst(hash,blobs.get(hash));
    expect(current.nodes.a.text).toBe(draft.text);
    const sent=ops.length;
    await writers[1]({...draft,hash,base:current,text:base.nodes.a.text});
    for(let i=0;i<10;i++){ room.settle(); await Bun.sleep(5); }
    for(const s of users) s.connection.close();
    expect(errors).toEqual([]);
    expect(ops.length).toBe(sent+1);
    for(const s of users) {
      const {rev,astSha256}=pointer(s);
      expect(rev).toBe(2);
      const restored=await decodeAst(astSha256,blobs.get(astSha256));
      expect(restored.nodes.a.text).toBe(base.nodes.a.text);
      expect(restored.nodes.a.provenance.peer).toBe(users[1].connection.client);
    }
  });
}

test("a delayed pointer rebases after two remote revisions", async () => {
  const {room,users,writers,draft,el,blobs,errors,pause,resume}=await writingRoom();
  pause();
  await writers[0](draft);
  for(const text of ["first","second"]) {
    const hash=users[1].eds.board.doc.get(el.id).customData.artboard.astSha256;
    await writers[1]({...draft,hash,base:await decodeAst(hash,blobs.get(hash)),nodeId:"b",text});
    room.settle();
  }
  expect(users[0].pending).toBe(1);
  resume();
  for(let i=0;i<10;i++){ room.settle(); await Bun.sleep(5); }
  for(const s of users) {
    const {rev,astSha256}=s.eds.board.doc.get(el.id).customData.artboard;
    expect(rev).toBe(3);
    const ast=await decodeAst(astSha256,blobs.get(astSha256));
    expect([ast.nodes.a.text,ast.nodes.b.text]).toEqual(["edited one","second"]);
    s.connection.close();
  }
  expect(errors).toEqual([]);
});

test("two simultaneous writers rebase the displaced pointer through the reference room", async () => {
  const {room,users,writers,draft,el,blobs,errors,ops,bytes}=await writingRoom();
  await Promise.all([writers[0](draft),writers[1]({...draft,nodeId:"b",text:"edited two"})]);
  for (let i=0;i<10;i++) { room.settle(); await Bun.sleep(5); }
  expect(errors).toEqual([]);
  const pointers=users.map(s=>s.eds.board.doc.get(el.id).customData.artboard);
  expect(pointers[0]).toEqual(pointers[1]);
  expect(pointers[0].rev).toBe(2);
  const key=pointers[0].astSha256;
  const merged=await decodeAst(key,blobs.get(key));
  expect(merged.nodes.a.text).toBe("edited one");
  expect(merged.nodes.b.text).toBe("edited two");
  expect(merged.nodes.a.provenance.humanEditedProps).toContain("text");
  expect(ops.every(op=>op.uploaded && op.size<=1024)).toBe(true);
  expect(users[0].connection.fitsArtboardOp(el,{...pointers[0],title:"界".repeat(400)})).toBe(false);
  const sent=ops.length;
  users[0].uploadBlob=async()=>false;
  await expect(writers[0]({...draft,base:merged,hash:key,text:"keep"})).rejects.toThrow("upload");
  users[0].fetchAstBytes=async()=>bytes;
  await expect(writers[0](draft)).rejects.toThrow("hash");
  expect(ops.length).toBe(sent);
  expect(Object.keys(users[0].eds.board.doc.files)).toEqual([]);
  for (const s of users) s.connection.close();
});
test("valid token overrides survive mixed board metadata", () => {
  const tokens=designTokens({designMd:"...",nested:{}, "--x":"url(https://bad)", "--good":"#123456"});
  expect(emitHtmlCss(base,{tokens}).css).toContain("--good: #123456");
});

test("an opaque frame accepts fresh layout only, remaps tokens, respects covering paint and unmounts on downgrade", async () => {
  const {board,items,els}=fixture();
  const bytes=encodeAst(base);
  els[0].customData.artboard.astSha256=await astHash(bytes);
  const win=new EventTarget();
  let frame, port, removed=false, writable=true, covering=false;
  const layer={style:{},appendChild(child){frame=child;}};
  const doc={
    defaultView:win,querySelector:()=>null,
    createElement:tag=>tag==="div"?layer:{
      style:{},setAttribute(k,v){this[k]=v;}, remove(){removed=true;},
      contentWindow:{postMessage(_,target,ports){port=ports[0];}},
    },
  };
  board.paintAt=()=>({el:els[0]});
  const notes={paintAt:()=>covering};
  const session={eds:{board,notes},paintedEditors:()=>[board,notes],canWriteStream:()=>writable,fetchAstBytes:async()=>bytes};
  let changed;
  const overlay=createArtboardOverlay({append(){}},session,()=>changed?.(),doc);
  const paint=()=>overlay.sync(items.slice(0,1),false,"0");
  expect(paint().foreground).toBeNull();
  expect(frame.sandbox).toBe("allow-scripts");
  const msg=new Event("message");
  win.dispatchEvent(Object.assign(msg,{source:frame.contentWindow,data:{nonce:frame.src.split("#")[1]}}));
  const next=()=>new Promise(resolve=>{port.onmessage=e=>resolve(e.data);});
  const first=await next();
  expect(Object.keys(first).sort()).toEqual(["css","html"]);
  const row={nodeId:"root",type:"artboard",parentId:null,isText:false,rect:{x:0,y:0,width:40,height:40}};
  const post=render=>port.postMessage({render,layoutTable:[row]});
  await new Promise(resolve=>{changed=resolve;post(1);});
  expect(paint().foreground).toEqual([]);
  expect(overlay.hit({x:10,y:10}).row.nodeId).toBe("root");
  covering=true;
  expect(overlay.hit({x:10,y:10})).toBeNull();
  covering=false;
  board.paintAt=()=>({el:els[1]});
  expect(overlay.hit({x:10,y:10})).toBeNull();
  board.doc.appState={herdr:{tokens:{designMd:"a","--test":"#123456"}}};
  // New tokens render in place: the frame keeps its pixels and its layout until the sandbox answers for them.
  const mounted=frame;
  expect(paint().foreground).toEqual([]);
  expect(frame.style.visibility).toBe("visible");
  expect((await next()).css).toContain("--test: #123456");
  const old=row.rect;
  row.rect={...old,width:80};
  post(1);
  await Bun.sleep(10);
  expect(overlay.nodeRectOf("board","0","root")).toEqual(old);
  await new Promise(resolve=>{changed=resolve;post(2);});
  paint();
  expect(overlay.nodeRectOf("board","0","root")).toEqual(row.rect);
  expect(frame).toBe(mounted);
  for (const selected of [false,true]) for (const focused of [null,"0"]) {
    board.sel = new Set(selected ? ["0"] : []);
    overlay.sync(items.slice(0,1),false,focused);
    expect(frame.style.visibility).toBe("visible");
    expect(layer.style.pointerEvents).toBe("none");
    expect(frame.style.pointerEvents).toBe("none");
  }
  board.view.x += 5;
  paint();
  expect(frame.style.willChange).toBe("transform");
  await Bun.sleep(180);
  expect(frame.style.willChange).toBe("");
  writable=false;
  expect(paint().foreground).toBeNull();
  expect(removed).toBe(true);
  port.close();
});

test("editing preserves provenance, advances the clock and rejects expanded nodes", () => {
  const original = structuredClone(base);
  original.nodes.a.provenance = { lastEditedBy: "ai", lamport: 7, humanEditedProps: ["style"] };
  const draft = { base: original, nodeId: "a", text: "revised" };
  const local = editText(draft, "writer");
  expect(original.nodes.a.text).toBe("one");
  expect(local.nodes.a.provenance).toEqual({
    lastEditedBy: "human", lamport: 8, peer: "writer", humanEditedProps: ["style", "text"],
  });
  expect(() => editText({ ...draft, nodeId: "instance::text" }, "writer")).toThrow("Component");
});
