// From this folder: node capture.mjs [page ...]. Replaces the reviewed set.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
const shot = join(homedir(),'.claude','tools','screenshot','shot.mjs')
const pages=process.argv.length>2?process.argv.slice(2):
 ['new','thread','run','terminal','child','desk','receipt','settings','usage','setup','project','appearance','proxies','agents','follow','instructions','roles','commands','palette','steer','delivered','decision']
mkdirSync('shots',{recursive:true})
const jobs=[]
for(const theme of ['light','dark']){
  for(const [w,h] of [[1440,900],[1280,800],[1920,1080]]){
    if(w!==1440&&!pages.includes('thread'))continue
    const screens=w===1440?pages:['thread']
    const url=new URL('index.html?capture='+screens.join(',')+'#'+screens[0],import.meta.url).href
    const file='shots/'+screens.at(-1)+'-'+theme+(w===1440?'':'-'+w)+'.png'
    jobs.push([shot,url,file,'--width',String(w),'--height',String(h),'--scheme',theme,'--wait','80','--steps','measure.js'])
  }
}
async function worker(){
  while(jobs.length){
    const run=spawn(process.execPath,jobs.shift(),{windowsHide:true,stdio:'inherit'})
    await new Promise((resolve,reject)=>run.on('exit',code=>code===0?resolve():reject(new Error(String(code)))))
  }
}
await Promise.all([worker(),worker()])
