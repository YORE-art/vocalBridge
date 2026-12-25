const vm=require("vm"),fs=require("fs"),path=require("path"),assert=require("node:assert/strict");
const read=n=>fs.readFileSync(path.join(__dirname,n),"utf8");
const ctx={Float32Array,Uint8Array,DataView,Math,console};
vm.createContext(ctx);vm.runInContext(read("bridge.js"),ctx);
const bytes=new Uint8Array(16+4*8),v=new DataView(bytes.buffer);
v.setUint32(0,0x3142495a,true);v.setUint32(4,48000,true);v.setUint32(8,4,true);v.setUint32(12,21,true);
for(let i=0;i<8;i++)v.setFloat32(16+i*4,i%2?-.25:.5,true);
ctx.bytes=bytes;vm.runInContext("var results=[];var parser=new BridgeParser(p=>results.push(p));parser.push(bytes.slice(0,7));parser.push(bytes.slice(7,23));parser.push(bytes.slice(23));",ctx);
assert.equal(ctx.results.length,1);assert.equal(ctx.results[0].seq,21);assert.equal(ctx.results[0].pcm[0],.5);assert.equal(ctx.results[0].pcm[1],-.25);
assert.throws(()=>vm.runInContext("parser.push(new Uint8Array(16))",ctx));
let klass;const work={Float32Array,Math,sampleRate:48000,AudioWorkletProcessor:class{constructor(){this.port={postMessage(){}}}},registerProcessor:(n,p)=>klass=p};
vm.createContext(work);vm.runInContext(read("bridge-worklet.js"),work);
const p=new klass(),pcm=new Float32Array(512);for(let i=0;i<512;i+=2){pcm[i]=.5;pcm[i+1]=-.25;}
for(let k=0;k<24;k++)p.port.onmessage({data:{rate:48000,seq:k*256,pcm}});
const l=new Float32Array(128),r=new Float32Array(128);p.process([],[[l,r]]);assert.equal(l[64],.5);assert.equal(r[64],-.25);
const remix=read("remix.js");assert.ok(remix.includes("stemSchedule(t,i,el.currentTime,now)"));assert.ok(remix.includes("stemSchedule(t,1,cueStart,now)"));assert.ok(remix.includes("reschedulePreviewLanes([1])"));
console.log("PASS stream framing, L/R preservation, queue output and backing-only timing wiring in preview/export/retake");
