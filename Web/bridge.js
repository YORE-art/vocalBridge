// Same-origin HTTP stream. The plugin binds only to 127.0.0.1 and generates a new session URL.
let bridgeSession=null;
class BridgeParser {
  constructor(onPacket){this.rest=new Uint8Array();this.onPacket=onPacket;}
  push(chunk){
    const bytes=new Uint8Array(this.rest.length+chunk.length);bytes.set(this.rest);bytes.set(chunk,this.rest.length);
    let at=0;while(bytes.length-at>=16){
      const v=new DataView(bytes.buffer,at);
      if(v.getUint32(0,true)!==0x3142495a)throw Error("Invalid bridge packet");
      const rate=v.getUint32(4,true),frames=v.getUint32(8,true),seq=v.getUint32(12,true);
      if(!frames||frames>256||rate<8000||rate>384000)throw Error("Invalid bridge packet layout");
      if(bytes.length-at<16+frames*8)break;
      const pcm=new Float32Array(frames*2);
      for(let i=0;i<pcm.length;i++)pcm[i]=v.getFloat32(16+i*4,true);
      this.onPacket({rate,seq,pcm});at+=16+frames*8;
    }this.rest=bytes.slice(at);
  }
}
async function connectBridge(ctx){
  if(bridgeSession)throw Error("A bridge is already connected");
  if(location.hostname!=="127.0.0.1")throw Error("Open VocalRoom directly from the VST3 plugin, not the public website.");
  await ctx.audioWorklet.addModule("./bridge-worklet.js");
  const dest=ctx.createMediaStreamDestination(), node=new AudioWorkletNode(ctx,"zi-bridge-receiver",{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[2],channelCount:2,channelCountMode:"explicit"});
  node.connect(dest);
  const controller=new AbortController(), session={node,dest,controller,active:true};bridgeSession=session;
  const setStatus=s=>{const el=document.getElementById("bridgeStatus");if(el)el.textContent=s;};
  let readyResolve,readyReject;const ready=new Promise((res,rej)=>{readyResolve=res;readyReject=rej;});ready.catch(()=>{});
  const parser=new BridgeParser(p=>{node.port.postMessage(p,[p.pcm.buffer]);});
  node.port.onmessage=e=>{if(e.data.type==="ready"){readyResolve();}else if(e.data.type==="stats")setStatus("Bridge • "+e.data.queuedMs+" ms queue · dropouts "+e.data.underruns+" · resets "+e.data.overruns);};
  const timer=setTimeout(()=>{readyReject(Error("No audio blocks from DAW. Enable track monitoring and ensure the plugin is processing."));controller.abort();},8000);
  (async()=>{try{
    const response=await fetch("./pcm",{signal:controller.signal,cache:"no-store"});
    if(!response.ok||!response.body)throw Error("Bridge connection failed ("+response.status+")");
    const reader=response.body.getReader();
    while(session.active){const {done,value}=await reader.read();if(done)break;parser.push(value);}
    if(session.active)throw Error("Bridge stream ended. Reopen from plugin.");
  }catch(e){if(session.active){readyReject(e);setStatus(e.message);if(connected){if(recorder){session.dest.stream.getTracks().forEach(t=>t.stop());pendingFailure="Bridge disconnected: "+e.message;stopRecording();}else{release();message(e.message);}}}}
  })();
  try{await ready;clearTimeout(timer);return dest.stream.getAudioTracks()[0];}
  catch(e){clearTimeout(timer);disconnectBridge();throw e;}
}
function disconnectBridge(){
  const s=bridgeSession;bridgeSession=null;if(!s)return;
  s.active=false;s.controller.abort();s.node.port.onmessage=null;try{s.node.disconnect();}catch(e){}
  s.dest.stream.getTracks().forEach(t=>t.stop());
}
