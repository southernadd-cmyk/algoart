// Capture the deployed 3D gallery, including its current tower and today's floor.
// This runs on a GitHub-hosted runner with software WebGL enabled.
import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';

const out='reel-capture';
const url='https://southernadd-cmyk.github.io/algoart/gallery/visit/?debug=1&svg-export=1';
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
  const capture=async(label,method,arg)=>{
    const result=await page.evaluate(method,arg);
    await page.waitForTimeout(600);
    const path=`${out}/${label}.jpg`;
    const image=await page.screenshot({path,type:'jpeg',quality:92,timeout:90000});
    if(image.length<25000)throw Error(`Invalid ${label} image (${image.length} bytes)`);
    manifest.shots.push({label,path,bytes:image.length,result});
    console.log(`CAPTURE ${label}: ${image.length} bytes`);
  };
  await capture('current-tower',()=>window.__phiReceptionPreview.overview());
  // The built-in overview is fixed at the lower part of the tower. Its November
  // screenshot looks almost identical, despite 28 new floors. Make current
  // documentary cameras from the running scene, preserving actual geometry.
  await page.evaluate(()=>window.__phiReceptionPreview.resume());
  await page.evaluate(()=>{
    const {scene}=window.__PP_EXPORT_SCENE__;
    scene.traverse(object=>{
      if(!object.isMesh||!object.visible)return;
      const previous=object.onBeforeRender;
      object.onBeforeRender=function(...args){
        window.__reelRenderer=args[0];object.onBeforeRender=previous;
        if(previous)previous.apply(this,args);
      };
    });
  });
  await page.waitForFunction(()=>!!window.__reelRenderer,null,{timeout:15000});
  const towerView=({height,full})=>{
    const {scene,camera}=window.__PP_EXPORT_SCENE__;
    const renderer=window.__reelRenderer;
    const view=camera.clone();view.fov=full?52:55;view.near=.1;view.far=800;
    view.aspect=1440/900;view.updateProjectionMatrix();
    if(full){
      view.position.set(285,200,-385);view.lookAt(0,180,0);
      if(scene.fog){scene.fog.near=500;scene.fog.far=800;}
    }else{
      view.position.set(95,height+8,-145);view.lookAt(0,height,0);
    }
    renderer.setAnimationLoop(null);renderer.render(scene,view);
    return {height,full,floors:window.__phiTowerExterior?.otherFloors+1,
      fog:scene.fog?[scene.fog.near,scene.fog.far]:null};
  };
  await capture('current-full-height',towerView,{height:180,full:true});
  await capture('current-upper-tower',towerView,{height:310,full:false});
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
  await page.evaluate(()=>window.__phiEditorialCapture.resume());
  await page.waitForFunction(()=>window.__sculptureSplats?.().active>0,null,{timeout:120000});
  const sculptureView=({dx,dz})=>{
    const {scene,camera,THREE}=window.__PP_EXPORT_SCENE__;
    const bodies=[];scene.traverse(o=>{
      if(o.userData?.sculptureRepresentation==='splats'&&o.visible){
        const position=o.getWorldPosition(new THREE.Vector3());
        bodies.push({object:o,position});
      }
    });
    const floor=window.__phiLiftState?.floor;
    const floorY=floor*6.2;
    const current=bodies.filter(b=>Math.abs(b.position.y-floorY)<8);
    if(!current.length)throw Error('No splat sculpture on the current floor: '+
      JSON.stringify({floor,floorY,positions:bodies.map(b=>b.position.toArray()),
        splats:window.__sculptureSplats()}));
    const {object:body,position:centre}=current[0];
    const view=camera.clone();view.fov=55;view.near=.05;view.far=120;
    view.aspect=1440/900;view.updateProjectionMatrix();
    view.position.copy(centre).add(new THREE.Vector3(dx,1.3,dz));
    view.lookAt(centre.x,centre.y+.9,centre.z);
    const renderer=window.__reelRenderer;
    renderer.setAnimationLoop(null);renderer.render(scene,view);
    return {representation:body.userData.sculptureRepresentation,
      position:centre.toArray(),floor,active:window.__sculptureSplats().active,
      candidates:current.map(b=>b.position.toArray())};
  };
  for(const [name,dx,dz] of [
    ['east',3.2,0],['south',0,3.2],['west',-3.2,0],['north',0,-3.2]
  ])await capture('current-splat-sculpture-'+name,sculptureView,{dx,dz});
  if(manifest.shots.length!==12)throw Error('Expected twelve current 3D captures');
}finally{
  await writeFile(`${out}/manifest.json`,JSON.stringify(manifest,null,2)+'\n');
  await page.close().catch(()=>{});
  await browser.close();
}
