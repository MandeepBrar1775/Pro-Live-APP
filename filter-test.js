const {test}=require('node:test');
const assert=require('node:assert/strict');
const {defaults,active,processPixels}=require('./public/video-filters');

test('green key removes green and preserves foreground and alpha',()=>{
  const pixels=new Uint8ClampedArray([0,255,0,255, 255,0,0,255, 255,255,255,100]);
  processPixels(pixels,{keyEnabled:true});
  assert.equal(pixels[3],0);
  assert.equal(pixels[7],255);
  assert.equal(pixels[11],100);
});
test('blue key and color correction',()=>{
  const pixels=new Uint8ClampedArray([0,0,255,255, 255,0,0,255]);
  processPixels(pixels,{keyEnabled:true,keyColor:'#0000ff',saturation:0});
  assert.equal(pixels[3],0);
  assert.equal(pixels[7],255);
  assert.equal(pixels[4],pixels[5]);assert.equal(pixels[5],pixels[6]);
  assert.equal(active(defaults()),false);
  assert.equal(active({...defaults(),brightness:10}),true);
});
