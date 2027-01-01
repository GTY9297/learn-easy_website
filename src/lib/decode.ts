export const GLYPHS = '#%&*+=-_/\\<>[]{}?!$@0123456789';

export interface DecodeFrame { lines: Array<Array<{ char: string; dud: boolean }>>; resolved: number; total: number }
export function decodeFrame(from: string[], to: string[], elapsed: number, fast: boolean, seed: number): DecodeFrame {
 let index=0, resolved=0, total=0;
 const lines=to.map((line,row)=>{
  const old=from[row] ?? '';
  return Array.from({length:Math.max(old.length,line.length)},(_,col)=>{
   const i=index++, target=line[col]??'', previous=old[col]??'';
   // Stable per-position timing, with a new glyph at most every 50ms.
   const rand=(salt:number)=>{const n=Math.sin((i+1)*127.1+seed*31.7+salt*43.3)*43758.5453;return n-Math.floor(n)};
   const start=i*(fast?22:28)+rand(1)*(fast?60:120);
   const end=start+(fast?120:180)+rand(2)*(fast?200:420);
   if(target && target!==' '){total++;if(elapsed>=end)resolved++}
   if(elapsed>=end)return {char:target,dud:false};
   if(elapsed<start || (target===' ' && previous===' '))return {char:previous,dud:false};
   const glyph=GLYPHS[Math.floor(rand(3+Math.floor(elapsed/50))*GLYPHS.length)]!;
   return {char:glyph,dud:true};
  });
 });
 return {lines,resolved,total};
}
export function paintDecode(elements: Array<HTMLElement | null>, frame: DecodeFrame) {
 frame.lines.forEach((chars,i)=>{
  const el=elements[i];if(!el)return;
  const fragment=document.createDocumentFragment();let text='';
  const flush=()=>{if(text){fragment.append(document.createTextNode(text));text=''}};
  for(const c of chars){
   if(c.dud){flush();const span=document.createElement('span');span.className='dud';span.textContent=c.char;fragment.append(span)}
   else text+=c.char;
  }
  flush();el.replaceChildren(fragment);
 });
}
export function decodeDuration(from:string[],to:string[],fast:boolean) {
 const count=to.reduce((sum,line,i)=>sum+Math.max(line.length,(from[i]??'').length),0);
 return Math.max(0,count-1)*(fast?22:28)+(fast?320:600)+(fast?60:120);
}
