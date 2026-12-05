const view=bytes=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);

// Adobe PSD v1. Walk length-delimited sections without decoding or executing pixel data.
class Reader {
  constructor(data){ this.data=data; this.pos=0; }
  get left(){return this.data.length-this.pos}
  take(n){
    if(n<0||n>this.left)throw Error();
    const start=this.pos;this.pos+=n;return this.data.subarray(start,this.pos);
  }
  u8(){return this.take(1)[0]}
  u16(){return view(this.take(2)).getUint16(0)}
  u32(){return view(this.take(4)).getUint32(0)}
  tag(){return String.fromCharCode(...this.take(4))}
  block(){return new Reader(this.take(this.u32()))}
}
function layer(r){
  const begin=r.pos;
  const rect=view(r.take(16));
  const width=rect.getInt32(12)-rect.getInt32(4),height=rect.getInt32(8)-rect.getInt32(0);
  const n=r.u16();
  if(n>64||width<0||height<0)throw Error();
  const channels=Array.from({length:n},()=>({id:view(r.take(2)).getInt16(0),length:r.u32()}));
  if(r.tag()!=="8BIM")throw Error();
  r.take(6);
  const hidden=!!(r.u8()&2);
  r.take(1);
  const extra=r.block();
  extra.block();extra.block();
  const size=extra.u8();
  const bytes=extra.take(size);
  let name=bytes.every(c=>c<128)?String.fromCharCode(...bytes):"이름 인코딩 미확인";
  extra.take((3-size%4));
  let section=0,id;
  while(extra.left>=12){
    if(!["8BIM","8B64"].includes(extra.tag()))throw Error();
    const key=extra.tag(), block=extra.block();
    if(key==="luni"){
      const length=block.u32();
      name=new TextDecoder("utf-16be").decode(block.take(length*2).subarray(0,512));
    }else if(key==="lsct"||key==="lsdk")section=block.u32();
    else if(key==="lyid")id=block.u32();
    if(block.data.length%2 && extra.left && extra.data[extra.pos]===0)extra.take(1);
  }
  if(section>3||extra.take(extra.left).some(Boolean))throw Error();
  name=name.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,"").trim()||"이름 없음";
  return {name,hidden,section,width,height,id,channels,record:r.data.subarray(begin,r.pos)};
}

export function parseLayerRecords(data){
  const unknown={state:"unknown"};
  try{
    if(data.length>128*1024*1024)return unknown;
    const file=new Reader(data);
    if(file.tag()!=="8BPS"||file.u16()!==1||file.take(6).some(Boolean))return unknown;
    const channels=file.u16(),height=file.u32(),width=file.u32(),depth=file.u16();
    if(!channels||channels>56||!width||!height||width>30000||height>30000||depth!==8)return unknown;
    file.take(2);file.block();file.block();
    const mask=file.block(),compression=file.u16();
    if(compression>3||!file.left||(!compression&&file.left!==width*height*channels))return unknown;
    const info=mask.left?mask.block():new Reader(new Uint8Array(0));
    if(mask.left)mask.block();
    if(!info.left && mask.left)return unknown;
    const count=info.left?Math.abs(view(info.take(2)).getInt16(0)):0;
    if(count>512)return unknown;
    const records=Array.from({length:count},()=>layer(info));
    const layers=[];
    for(const {channels,record,...item} of records){
      const start=info.pos;
      for(const {id,length} of channels){
        const payload=info.take(length);
        if(!length && (item.section||!item.width||!item.height))continue;
        const compression=view(payload).getUint16(0);
        if(compression>3)return unknown;
        if(id>=-1 && item.width && item.height && !item.section){
          if(!compression && length!==2+item.width*item.height)return unknown;
          if(compression && length<=2)return unknown;
        }
      }
      if(item.section!==3)layers.push({...item,record,payload:info.data.subarray(start,info.pos)});
    }
    if(info.left>3||info.take(info.left).some(Boolean))return unknown;
    const groups=layers.filter(x=>x.section).length;
    return {state:"parsed",width,height,count:layers.length-groups,groups,layers};
  }catch{return unknown}
}
