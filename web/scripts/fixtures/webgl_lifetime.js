(()=>{
 const weak=new WeakMap(), bridgeIds=new WeakMap(), data=[];
 let nextBridge=0;
 const old=HTMLCanvasElement.prototype.getContext;
 const attach=(cx,ca)=>{
  if(weak.has(cx))return;
  const d={draw:0,loss:[],restore:0,ref:new WeakRef(cx),canvas:new WeakRef(ca)};
  weak.set(cx,d);data.push(d);
  ca.addEventListener('webglcontextlost',()=>d.loss.push(ca.isConnected));
  ca.addEventListener('webglcontextrestored',()=>d.restore++);
 };
 HTMLCanvasElement.prototype.getContext=function(name,...args){
   const cx=old.call(this,name,...args);
   if(cx&&['webgl','experimental-webgl','webgl2'].includes(name))attach(cx,this);
   return cx;
 };
 for(const k of [WebGLRenderingContext,WebGL2RenderingContext]){
   for(const n of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']){
      if(!Object.prototype.hasOwnProperty.call(k.prototype,n))continue;
      const f=k.prototype[n];
      k.prototype[n]=function(...args) {
        const d=weak.get(this);if(d){
          d.draw++;
          const bridge=window.__ymirWorld;
          if(bridge){
             if(!bridgeIds.has(bridge))bridgeIds.set(bridge,++nextBridge);
             const serial=bridgeIds.get(bridge);
             if(d.serial!==serial){
                d.serial=serial;
                d.sceneDraw=0;
                d.district=bridge.getTelemetry().districtId;
             }
             d.sceneDraw++;
          }
        }
        return f.apply(this,args);
      };
   }
 }
 window.__life=()=>data.map((d,i)=>{
   const c=d.ref.deref(), ca=d.canvas.deref();
   return {id:i,draw:d.draw,serial:d.serial??0,sceneDraw:d.sceneDraw??0,district:d.district??null,loss:d.loss.slice(),restore:d.restore,
           connected:!!ca?.isConnected, reachable:!!c, live:!!c&&!c.isContextLost()};
 });
})();
