const b=(...args)=>Buffer.from(args),s=str=>Buffer.from(str),cat=(...args)=>Buffer.concat(args);
const short=n=>b(n>>8,n),long=n=>cat(short(n>>16),short(n)),block=data=>cat(long(data.length),data);
const tag=(name,data)=>cat(s("8BIM"+name),block(data));
export function samplePsd(items=[{name:"배경",value:60},{name:"예고",value:140,hidden:true}],width=2,height=1){
  const head=cat(s("8BPS"),short(1),Buffer.alloc(6),short(3),long(height),long(width),short(8),short(3),long(0),long(0));
  const records=items.map(({name,hidden,id,section},i)=>{
    const extra=cat(long(0),long(0),b(1,65+i,0,0),
      tag("luni",cat(long(name.length),Buffer.from(name,"utf16le").swap16())),
      tag("lyid",long(id??i+1)),...(section?[tag("lsct",long(section))]:[]));
    return cat(long(0),long(0),long(height),long(width),short(3),...[0,1,2].map(i=>cat(short(i),long(2+width*height))),
      s("8BIMnorm"),b(255,0,hidden?2:0,0),block(extra));
  });
  const pixels=items.map(({value})=>cat(...[0,1,2].map(()=>cat(short(0),Buffer.alloc(width*height,value)))));
  const info=cat(short(items.length),...records,...pixels);
  const mask=items.length?cat(block(cat(info,Buffer.alloc(info.length%2))),long(0)):b();
  return cat(head,block(mask),short(0),Buffer.alloc(width*height*3,60));
}
