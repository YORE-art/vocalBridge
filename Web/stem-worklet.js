/* Capture both input buses on one Web Audio sample clock, before the mix faders. */
class StemCapture extends AudioWorkletProcessor {
 constructor(){super();this.active=false;this.used=0;this.frames=0;this.capacity=4096;this.allocate();this.port.onmessage=e=>{if(e.data==="start"){this.used=0;this.frames=0;this.active=true;}if(e.data==="stop"){this.active=false;this.flush();this.port.postMessage({type:"done",frames:this.frames});}}}
 allocate(){this.buf=new Float32Array(this.capacity*4);}
 flush(){if(!this.used)return;const data=this.buf.slice(0,this.used*4);this.port.postMessage({type:"chunk",data},[data.buffer]);this.used=0;this.allocate();}
 process(inputs,outputs){for(const output of outputs)for(const c of output)c.fill(0);if(!this.active)return true;
  const n=outputs[0]?.[0]?.length||128;
  for(let i=0;i<n;i++){for(let b=0;b<2;b++){const input=inputs[b]||[],l=input[0],r=input[1]||l;this.buf[this.used*4+b*2]=l?.[i]||0;this.buf[this.used*4+b*2+1]=r?.[i]||0;}this.used++;this.frames++;if(this.used===this.capacity)this.flush();}
  return true;
 }
}
registerProcessor("zi-stem-capture",StemCapture);
