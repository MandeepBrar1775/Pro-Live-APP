class ProLivePcm extends AudioWorkletProcessor {
  constructor(){super();this.buffer=new Float32Array(2048);this.position=0;}
  process(inputs){
    const input=inputs[0]?.[0];if(!input)return true;
    for(const sample of input){
      this.buffer[this.position++]=sample;
      if(this.position===this.buffer.length){this.port.postMessage(this.buffer,[this.buffer.buffer]);this.buffer=new Float32Array(2048);this.position=0;}
    }
    return true;
  }
}
registerProcessor('pro-live-pcm',ProLivePcm);
