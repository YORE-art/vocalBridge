const vm=require("vm"),fs=require("fs"),assert=require("node:assert/strict");
let Proc,posted=[];class Base{constructor(){this.port={postMessage:m=>posted.push(m),onmessage:null}}}
vm.runInNewContext(fs.readFileSync(require("path").join(__dirname,"stem-worklet.js"),"utf8"),{AudioWorkletProcessor:Base,registerProcessor:(name,p)=>{assert.equal(name,"zi-stem-capture");Proc=p},Float32Array});
const processor=new Proc();processor.port.onmessage({data:"start"});const n=128;
const l=new Float32Array(n).fill(.25),r=new Float32Array(n).fill(-.5),b=new Float32Array(n).fill(.75),out=new Float32Array(n).fill(1);
for(let i=0;i<35;i++)processor.process([[l,r],[b]],[[out]]);
processor.port.onmessage({data:"stop"});assert.equal(posted.at(-1).frames,4480);assert(out.every(x=>x===0));const chunks=posted.filter(p=>p.type==="chunk").map(p=>p.data);assert.equal(chunks.reduce((n,x)=>n+x.length,0),4480*4);
assert.deepEqual(Array.from(chunks[0].slice(0,4)),[.25,-.5,.75,.75]);
const ctx=vm.createContext({Blob,ArrayBuffer,Float32Array,DataView,Math,console});vm.runInContext(fs.readFileSync(require("path").join(__dirname,"remix.js"),"utf8"),ctx);ctx.record={frames:4480,rate:48000,parts:chunks};
(async()=>{const wav=await vm.runInContext("stemWav(record,0).arrayBuffer()",ctx),v=new DataView(wav);assert.equal(v.getUint16(22,true),2);assert.equal(v.getUint32(24,true),48000);assert.equal(v.getUint16(34,true),24);assert.equal(v.getUint32(40,true),4480*6);assert.equal(v.getUint8(46),32);assert.equal(v.getUint8(49),192);const backing=await vm.runInContext("stemWav(record,1).arrayBuffer()",ctx);assert.equal(new DataView(backing).getUint8(46),95);ctx.original={stems:{rate:1000,frames:400,parts:[new Float32Array(1600).fill(.25)],complete:true,hasBacking:true},offset:0,vocalOffset:0};
ctx.fresh={rate:1000,frames:400,parts:[new Float32Array(1600).fill(.75)],complete:true};
const patched=vm.runInContext("patchVocal(original,fresh,.1,.3,0)",ctx);
assert.equal(patched.parts[0][200*4],.75);assert.equal(patched.parts[0][200*4+1],.75);assert.equal(patched.parts[0][200*4+2],.25);assert.equal(patched.parts[0][50*4],.25);assert.equal(ctx.original.stems.parts[0][200*4],.25);
console.log("PASS PCM recorder: aligned independent buses, mono duplication, silence output, flush, independent 24-bit stereo WAV headers and samples.");})().catch(e=>{console.error(e);process.exit(1)});
