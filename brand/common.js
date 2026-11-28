function field(c, W, H, mask){
  const x=c.getContext('2d'); const chars='01#$%&*+=/<>{}[]?;:~^';
  x.font='500 14px "Geist Mono"'; x.textBaseline='top';
  let seed=7; const r=()=>(seed=(seed*16807)%2147483647)/2147483647;
  for(let y=0;y<H;y+=18) for(let i=0;i<W;i+=11){
    const a=mask(i,y); if(a<=0.02) continue;
    x.fillStyle=`rgba(255,255,255,${(a*(0.25+r()*0.75)).toFixed(3)})`;
    x.fillText(chars[Math.floor(r()*chars.length)],i,y);
  }
}
