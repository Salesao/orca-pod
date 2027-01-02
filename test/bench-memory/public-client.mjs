// One short-lived Node client per request, connected solely to its parent.
// The actual isolated ReMe worker and the ONNX session can remain warm.
process.once('message',value=>{
  process.once('message',result=>{
    console.log(JSON.stringify(result));
    process.disconnect();
  });
  process.send({value});
});
