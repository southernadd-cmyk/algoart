// Capture the deployed 3D gallery, including its current tower and today's floor.
// This runs on a GitHub-hosted runner with software WebGL enabled.
import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';

const out='reel-capture';
const url='https://southernadd-cmyk.github.io/algoart/gallery/visit/?debug=1';
await mkdir(out,{recursive:true});
const browser=await chromium.launch({headless:true,args:[
  '--no-sandbox','--enable-webgl','--use-angle=swiftshader',
  '--enable-unsafe-swiftshader','--disable-dev-shm-usage'
]});
const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
const manifest={capturedAt:new Date().toISOString(),source:url,shots:[],errors};
try {
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:120000});
  await page.waitForFunction(()=>!document.querySelector('#enter')?.disabled ||
    !!window.__galleryStartupError,null,{timeout:210000});
  const error=await page.evaluate(()=>window.__galleryStartupError||'');
  if(error)throw Error('Gallery failed to start: '+error);
  const mode=await page.evaluate(()=>window.__ppSculptureMode);
  if(mode!=='splats'||page.url().includes('sculptures=mesh'))
    throw Error('Current splat gallery did not load; mode='+mode+' URL='+page.url());
  await page.locator('#enter').click();
  await page.waitForFunction(()=>document.querySelector('#welcome')?.hidden &&
    window.__phiFullEngine?.roomCount>0 &&
    window.__phiReceptionPreview?.overview,
    null,{timeout:120000});
  await page.waitForTimeout(1500);
  // Preserve all world geometry, artwork and lighting; only remove toolbar chrome.
  await page.addStyleTag({content:'body > *:not(#world){visibility:hidden!important} #world{visibility:visible!important}'});
  const capture=async(label,method)=>{
    const result=await page.evaluate(method);
    await page.waitForTimeout(600);
    const path=`${out}/${label}.jpg`;
    const image=await page.screenshot({path,type:'jpeg',quality:92,timeout:90000});
    if(image.length<25000)throw Error(`Invalid ${label} image (${image.length} bytes)`);
    manifest.shots.push({label,path,bytes:image.length,result});
    console.log(`CAPTURE ${label}: ${image.length} bytes`);
  };
  await capture('current-tower',()=>window.__phiReceptionPreview.overview());
  await capture('current-square',()=>window.__phiSquareGraffiti.preview());
  await capture('current-reception',()=>window.__phiReceptionPreview.show('desk'));
  await capture('current-hologram',()=>window.__phiReceptionPreview.hologram());
  await capture('current-screens',()=>window.__phiEditorialCapture.td());
  await page.evaluate(()=>window.__phiEditorialCapture.resume());
  const edition=await page.evaluate(()=>window.__phiEditorialCapture.edition('2026-12-01'));
  if(edition?.date!=='2026-12-01'||edition.paintings<1)
    throw Error('Current exhibition floor failed to load: '+JSON.stringify(edition));
  await page.waitForFunction(()=>{const x=window.__phiFullEngine;
    return x?.date==='2026-12-01'&&x.paintings>0&&x.paintingsLoaded===x.paintings;
  },null,{timeout:180000});
  await capture('current-gallery-floor',()=>window.__phiEditorialCapture.painting());
  if(manifest.shots.length!==6)throw Error('Expected six current 3D captures');
}finally{
  await writeFile(`${out}/manifest.json`,JSON.stringify(manifest,null,2)+'\n');
  await page.close().catch(()=>{});
  await browser.close();
}
