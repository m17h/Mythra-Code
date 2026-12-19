// Run inside shot.mjs. Reuse each theme's browser for its 1440 px views.
const start=new URL(page.url())
const screens=start.searchParams.get('capture').split(',')
const theme=await page.evaluate(()=>matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')
const report=[]
for(const [i,name] of screens.entries()){
  if(i || ['palette','steer','delivered','decision'].includes(name)){
    start.hash=({palette:'desk',steer:'child',delivered:'proxies',decision:'desk'})[name]||name
    start.searchParams.set('screen',name)
    await page.goto(start.href)
  }
  await page.waitForSelector('main')
  if(name==='palette'){
    await page.keyboard.press('Control+k')
    await page.fill('input[type=search]','trackpad')
    await page.keyboard.press('ArrowDown')
  }
  if(name==='steer')await page.fill('[data-draft=child]','Test a two-finger pinch at 150% scale first.')
  if(name==='delivered'){
    await page.click('[data-do=checkProxy]')
    await page.waitForSelector('.proxy .landed')
    await page.click('.proxy [data-do="go:thread"]')
  }
  if(name==='decision'){
    await page.click('[data-do="entry:thread"]')
    await page.click('[data-do=scope]')
  }
  await page.mouse.move(1,1)
  await page.waitForTimeout(name==='new'?1450:210)
  const info = await page.evaluate(()=>{
    const page=location.hash
    const items=[...document.querySelectorAll('.navBody,.timeline,.pageScroll,.composer,.agentOpen,.instructionText textarea,.entry,.trim,main,aside')]
    const errors=items.flatMap(el=>{
      const x=el.scrollWidth-el.clientWidth, y=el.scrollHeight-el.clientHeight
      return x>1||y>1?[el.className+' '+x+'x'+y]:[]
    })
    if(errors.length) return page+' '+innerWidth+': '+errors.join(', ')
  })

  if(info)report.push(info)
  if(i<screens.length-1)await page.screenshot({path:'shots/'+name+'-'+theme+'.png'})
}
return report.join('\n')
