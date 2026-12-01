// Record authentic turn-by-turn browser-canvas replays of three published
// Confluence portraits. All frames come from the artist's own Step control.
import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const ROOT='confluence-replay';
const BASE='https://southernadd-cmyk.github.io/algoart';
const pieces=[
  {date:'2026-12-01',id:'2026-12-01-C01'},
  {date:'2026-11-30',id:'2026-11-30-C01'},
  {date:'2026-11-29',id:'2026-11-29-C01'}
];
await mkdir(ROOT,{recursive:true});
const browser=await chromium.launch({headless:true,args:[
  '--no-sandbox','--disable-dev-shm-usage'
]});
const manifest={capturedAt:new Date().toISOString(),pieces:[]};
const page=await browser.newPage({viewport:{width:1440,height:1800},deviceScaleFactor:1});
const errors=[];page.on('pageerror',e=>errors.push(e.message));

try{
  for(const piece of pieces){
    errors.length=0;
    const out=`${ROOT}/${piece.id}`;
    await mkdir(out,{recursive:true});
    await page.goto(`${BASE}/gallery/${piece.date}/`,{
      waitUntil:'domcontentloaded',timeout:90000});
    const card=page.locator(`article[id="${piece.id}"][data-material="confluence"]`);
    await card.waitFor({timeout:45000});
    const orientation=await card.getAttribute('data-orientation');
    if(orientation!=='portrait')throw Error(`${piece.id} is not a portrait`);
    const sourceURL=await card.locator('.art-image-link').first().getAttribute('href');
    const sourceImageURL=await card.locator('img').first().getAttribute('src');
    const alt=await card.locator('img').first().getAttribute('alt');
    const roster=await card.locator('.confluence-voices li').allTextContents();
    if(!sourceURL?.includes('/confluence/?s='))throw Error('No share state for '+piece.id);
    const item={...piece,sourceURL,sourceImageURL,alt,roster,frames:[],errors:[]};
    manifest.pieces.push(item);
    console.log('OPEN '+piece.id+' '+roster.join(' | '));

    await page.goto(sourceURL,{waitUntil:'domcontentloaded',timeout:90000});
    await page.waitForFunction(()=>{
      const status=document.querySelector('#summary')?.textContent;
      if(status==='Could not render this study.')throw Error('Confluence study failed');
      const match=document.querySelector('#counter')?.textContent?.match(/^(\d+)\s*\/\s*(\d+)\s+turns$/);
      return match && +match[2]>0 && +match[1]===+match[2] &&
        document.querySelector('#play')?.textContent==='Replay';
    },null,{timeout:240000});
    if(errors.length)throw Error('Page errors: '+errors.join(' | ').slice(0,650));
    const total=Number((await page.locator('#counter').textContent()).match(/\/\s*(\d+)\s+turns/)[1]);
    if(total<5||total>100)throw Error('Unexpected turn count '+total);
    item.totalTurns=total;

    // A Replay click resets the real renderer, and the second click pauses it
    // before its first animation-frame turn. The blank paper is then frame 0.
    await page.evaluate(()=>{
      document.getElementById('play').click();
      document.getElementById('play').click();
    });
    await page.waitForFunction(()=>document.querySelector('#counter')?.textContent?.startsWith('0 / '),
      null,{timeout:10000});

    const capture=async(turn)=>{
      const shot=await page.evaluate(()=>{
        const canvas=document.getElementById('shared');
        const decision=document.querySelector('#decisions li');
        return {
          jpeg:canvas.toDataURL('image/jpeg',.91).split(',')[1],
          width:canvas.width,height:canvas.height,
          counter:document.getElementById('counter').textContent,
          artist:decision?.querySelector('strong')?.textContent||'',
          action:decision?.querySelector('.detail')?.textContent||'',
          colour:decision?.querySelector('.swatch')?.style.background||''
        };
      });
      const count=Number(shot.counter.match(/^(\d+)/)?.[1]);
      if(count!==turn||shot.width!==1000||shot.height!==1400)
        throw Error(`Invalid turn ${turn} in ${piece.id}: ${JSON.stringify(shot).slice(0,160)}`);
      const buf=Buffer.from(shot.jpeg,'base64');
      // Blank paper and early sparse marks compress far below a finished JPEG.
      if(buf.length<2000)throw Error('Invalid canvas frame at turn '+turn);
      const file=`frame-${String(turn).padStart(2,'0')}.jpg`;
      await writeFile(`${out}/${file}`,buf);
      item.frames.push({turn,file,bytes:buf.length,
        sha256:createHash('sha256').update(buf).digest('hex'),
        artist:shot.artist,action:shot.action,colour:shot.colour});
    };
    await capture(0);
    for(let turn=1;turn<=total;turn++){
      await page.evaluate(()=>document.getElementById('step').click());
      await page.waitForTimeout(85);
      await capture(turn);
      if(turn%8===0||turn===total)console.log(piece.id+' '+turn+'/'+total);
    }
    if(new Set(item.frames.map(f=>f.sha256)).size<Math.ceil(total*.75))
      throw Error('Too few distinct drawing stages in '+piece.id);
    if(errors.length)throw Error('Replay errors: '+errors.join(' | ').slice(0,650));
    try{
      const response=await page.request.get(sourceImageURL,{timeout:45000});
      if(response.ok())await writeFile(`${out}/published-original.jpg`,await response.body());
      else item.errors.push('Published JPEG HTTP '+response.status());
    }catch(error){item.errors.push('Published JPEG download: '+String(error));}
    await writeFile(`${out}/metadata.json`,JSON.stringify(item,null,2)+'\n');
    console.log('DONE '+piece.id+' '+item.frames.length+' real canvas states');
  }
}finally{
  await writeFile(`${ROOT}/manifest.json`,JSON.stringify(manifest,null,2)+'\n');
  await page.close().catch(()=>{});
  await browser.close();
}
