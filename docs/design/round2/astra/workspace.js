const $ = sel => document.querySelector(sel)
const app = $('#app'), layer = $('#layer')
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const key = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl '
const btn = (action,content,css='',label='',attrs='') =>
  `<button class="${css}" data-do="${action}" ${label?`title="${esc(label)}" aria-label="${esc(label)}"`:''} ${attrs}>${content}</button>`
const ib = (action,name,label,css='') => btn(action,icon(name),'iconBtn '+css,label)
const withArrow = content => content+icon('down','fine')
const named = (name,txt) => icon(name)+`<span class="trim">${txt}</span>`
const nav = (to,content,cls='',label='') => btn('go:'+to, content,cls,label)
const devices = ['ZEDS-PC','MacBook Pro']
const projects = [
  ['Gecko Studio',0,['thread','proxies','audio']],
  ['Mythra Code',0,['receipt','connect','search']],
  ['Dustwake',1,['dock','light','trails']],
  ['Foliage',1,['orbit','asset']]
]
const threads = {
  thread:['Anchor timeline zoom','shield','2m'],
  child:['Test trackpad zoom','shield','1m'],
  math:['Trace frame offsets','work','1m'],
  proxies:['Check proxy playback','work','1m'],
  audio:['Match audio fades','idle','1h'],
  receipt:['Prevent duplicate sends','receipt','8m'],
  connect:['Resume a lost session','fail','12m'],
  search:['Search archived threads','idle','2h'],
  dock:['Docking camera easing','question','4m'],
  light:['Cabin light at dusk','work','9m'],
  trails:['Shorten engine trails','idle','3h'],
  orbit:['Orbit around selection','work','15m'],
  asset:['Reimport texture maps','idle','1d']
}
const samples = {
  proxies:['Check for drift at 150% scale with proxies enabled.','The source and proxy durations agree. I’m testing the frame under the pointer through ten zoom cycles.'],
  audio:['Match the audio fade handles to the clip edges.','The handles now use the same inset on both edges. I checked the 1× and 2× layouts.'],
  connect:['Resume a detached session after a computer wakes.','The fake transport is still sending an extra disconnect when the laptop wakes.'],
  search:['Include archived threads in quick search.','Archived results now appear below open threads when the query matches.'],
  dock:['Ease the camera into the berth when I dock.','The approach is smoother. There are two ways to handle the last few frames.'],
  light:['Warm the cabin lamps after sunset without losing the rack labels.','I’m checking each label against the updated night lighting.'],
  trails:['Reduce the length of the engine trails at cruising speed.','The tails clear the landing pad at cruise and stay long during boost.'],
  orbit:['Use the selected object as the orbit pivot.','I’m checking how the pivot changes when a group is selected.'],
  asset:['Preserve texture mapping when I replace a source file.','Replacement textures now inherit the original UV settings.']
}
const initial = location.hash.slice(1) || 'desk'
const state = {
  page: initial, project:0, theme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',
  children:false, folded:new Set(), hidden:false, drawer:false, returnTo:'thread',
  scope:false, answer:'', question:'', queue:'Check zoom at 125% display scaling too.', stopped:{},
  server:initial==='run', started:initial==='run', command:'pnpm dev', before:'',
  inputs:{}, drafts:{}, turns:{}, attach:{}, journal:{}, done:'The frame under the cursor stays put at every zoom level.',
  bucket:'Both machines', selected:0, fromDesk:false, attempt:'A', range:'Last 7 days', group:'Model',
  billing:'ChatGPT Pro', isolated:{}, agent:'GPT-6.3', sync:'2 min ago', mic:'', review:{}, deskKey:'',
  branch:'main', checkout:'New worktree', childName:'child', notices:[], submitted:'', pages:[],
  custom:[], checked:false, reset:'', ready:false, held:false
}
const s = state
const secondary = () => ['run','terminal','child','math'].includes(s.page)
s.owner='thread'
s.sessions={'thread':s.server}
const panelOwner=()=>secondary()?s.owner:s.page
const focused = () => panelOwner()==='fullchild'?s.childName:panelOwner()
const branchName=()=>({thread:'fix/zoom-anchor',child:'test/trackpad',math:'fix/zoom-anchor',proxies:'test/proxy-drift',connect:'mythra/resume-A'}[focused()]||'main')
const isChild = id => ['math','child'].includes(id)
const projectOf = id => projects.findIndex(p=>p[2].includes(id))
const project = () => projects[s.project][0]
const host = () => devices[projects[s.project][1]]
const device = (idx) => icon(idx?'laptop':'monitor')+devices[idx]
const requestCount = () => Number(!s.answer&&!s.stopped.child)+Number(!s.question)
function activity(id) {
  if(s.stopped[id]) return 'idle'
  if(['thread','child'].includes(id)) return s.answer||s.stopped.child?'work':'shield'
  if(id==='dock' && s.question) return 'work'
  if(id==='receipt' && s.review.A && s.review.B) return 'check'
  return threads[id][1]
}
function foldRow(id,body,css) {
  return btn('fold:'+id,body+icon(s.folded.has(id)?'caret':'down','fine disclosure'),css,'',`aria-expanded="${!s.folded.has(id)}"`)
}
function threadRow(id) {
  const [title,,age] = threads[id]
  const active = (isChild(s.page)?s.page:focused())===id
  const label={shield:'Needs approval',work:'Running',question:'Question',fail:'Checks failed',idle:'Idle',receipt:'Ready to review',check:'Reviewed'}
  return nav(id,named(activity(id),esc(title))+`<time>${age}</time>`,'threadRow '+(active?'active':''),title+' · '+label[activity(id)])
}
function treeItem(id) {
  if(id!=='thread') return threadRow(id)
  const open=s.children
  const n=['math','child'].filter(c=>activity(c)==='work').length
  return threadRow(id)+btn('children',icon(open?'down':'caret','fine')+`2 children · ${n} running`,'countRow','',`aria-expanded="${open}"`)+
    (open?`<div class="subtree">${threadRow('math')}${threadRow('child')}</div>`:'')
}
function navigatorView(){
  const tree = devices.map((machine,i)=>{
    const group='host'+i
    const list=projects.map(([name,machineId,items],p)=>{
      if(i!==machineId) return ''
      return `<div class="line project">${foldRow(p,named(['film','code','rocket','leaf'][p]||'folder',esc(name)),'projectRow')}${ib('project:'+p,'settings','Configure '+name)}</div>`+(s.folded.has(String(p))?'':items.map(treeItem).join(''))
    }).join('')
    return `<section>${foldRow(group,device(i),'machineRow')}${s.folded.has(group)?'':list}</section>`
  }).join('')
  return `<nav aria-label="Projects and threads">
    <div class="brand"><img src="mark.svg" alt="">Mythra Code ${ib('palette','search','Search threads and commands · '+key+'K')}</div>
    <div class="navHead">${nav('new',named('new','New thread')+`<kbd>${key}N</kbd>`,'dest '+(s.page==='new'?'active':''))}
      ${nav('desk',named('desk','Desk')+(requestCount()?`<b class="counter">${requestCount()}</b>`:''),'dest '+(s.page==='desk'?'active':''))}${nav('setup',named('plus','Add project'),'dest '+(s.page==='setup'?'active':''))}</div>
    <div class="navBody" data-scroll="navigator">${tree}</div>
    <div class="navFoot">
      ${nav('usage',named('usage','Usage'),'dest '+(s.page==='usage'?'active':''))}
      <div class="line">${nav('settings',named('settings','Settings'),'dest '+(['settings','appearance'].includes(s.page)?'active':''))}
        </div>
    </div></nav>`
}
const narrow = matchMedia('(max-width:1619px)')
const compact = matchMedia('(max-width:1059px)')
const collapsed = () => (secondary()&&narrow.matches)||compact.matches||s.hidden
function bar(){
  const page=s.page
  const standalone={setup:'Project setup',project:'Project settings',appearance:'Settings',desk:'Desk',usage:'Usage',settings:'Settings',new:'New thread',receipt:'Receipt',connect:'Receipt'}
  const checkout = branchName()
  const makeCrumb = k => `<span class="crumb">${k}</span>`
  const location = standalone[page]?
    (['receipt','connect'].includes(page)?makeCrumb(esc(project()))+icon('caret','fine'):'')+`<strong>${standalone[page]}</strong>`:
    `<strong>${esc(project())}</strong>${icon('caret','fine')}${makeCrumb(icon('branch')+checkout)}${makeCrumb(device(projects[s.project][1]))}`
  const controls=standalone[page]?
    (page==='desk'?btn('hosts',withArrow(icon('layers')+s.bucket),'toolButton'):
    page==='usage'?btn('range',withArrow(icon('clock')+s.range),'toolButton'):
    ['settings','receipt','connect','project','setup','appearance'].includes(page)?ib('return','close','Close and go back · Esc'):''):
    `${btn('output',icon(s.server?'work':'run')+(s.server?'Running':'Run'),'toolButton runCommand '+(page==='run'?'selected':''),s.server?'Show live output':'Run '+s.command)}
    ${ib('terminal','terminal','Terminal · '+key+'backtick',page==='terminal'?'selected':'')}
    ${ib('threadMenu','more','Thread actions')}`
  return `<header>${ib('navigator','panel','Toggle navigator · '+key+'B')}
    ${collapsed()?nav('desk',icon('desk')+'Desk '+(requestCount()?`<b class="counter">${requestCount()}</b>`:''),'quiet deskCount','Desk · '+key+'1'):''}
    <div class="place">${page==='desk'?'<div class="keys line"><kbd>J</kbd><kbd>K</kbd> Move <kbd>Enter</kbd> Open</div>':page==='usage'?device(0)+' · '+device(1):location}</div><div class="tools">${controls}</div></header>`
}
let lastPage
function draw(){
  const page=s.page, prior={}
  for(const el of document.querySelectorAll('[data-scroll]')) prior[el.dataset.scroll]=el.scrollTop
  applyTheme()
  const view = {setup:setupPage,project:projectPage,appearance:appearance,new:newThread,desk:desk,receipt:receipt,connect:failed,settings:settings,usage:usage}[page] || (()=>conversation(focused()))
  const panel = secondary()?`<div class="grip" role="separator" aria-label="Resize side panel" tabindex="0" aria-orientation="vertical"></div>
    <aside>${isChild(page)?childPanel():consolePanel()}</aside>`:''
  app.className=(secondary()?'split ':'')+(collapsed()?'collapsed ':'')+(s.drawer?'peek':'')
  app.innerHTML=`${!collapsed()||s.drawer?navigatorView():''}${s.drawer?'<div class="scrim" data-do="navigator"></div>':''}
    <main>${bar()}${view()}</main>${panel}`
  if(lastPage===page)$('aside')?.classList.add('stationary')
  mountLogo(lastPage!==page)
  lastPage=page
  for(const el of document.querySelectorAll('[data-scroll]')) {
    const id=el.dataset.scroll
    el.scrollTop=prior[id]??s.journal[id]??0
  }
  Object.assign(s.journal,prior)
  document.title=(threads[page]?.[0]||page[0].toUpperCase()+page.slice(1))+' · Mythra Code'
}
function go(page, viaDesk=false, track=true) {
  if(track&&!['terminal','run','math','child'].includes(page)&&page!==s.page) s.pages.push(panelOwner())
  s.sessions[focused()]=s.server
  if(['run','terminal'].includes(page))s.owner=panelOwner()
  if(isChild(page))s.owner='thread'
  if(page==='thread') s.children=false
  if(isChild(page)){s.childName=page;s.children=true}
  if(projectOf(page)!==-1) s.project=projectOf(page)
  if(isChild(page)||page==='fullchild') {s.project=0;s.children=true}
  if(page==='desk' && !viaDesk) s.selected=0
  s.drawer=false
  s.fromDesk=viaDesk
  s.page=page
  if(secondary()&&focused()!=='thread'&&projectOf(focused())!==-1)s.project=projectOf(focused())
  s.server=!!s.sessions[focused()]
  s.command=config().command
  history.replaceState(null,'','#'+page)
  draw()
}
function back(){
  if(s.drawer) {s.drawer=false; draw();return}
  if(secondary()){go(s.owner,false,false);return}
  if(s.page==='fullchild'){go('thread',false,false);return}
  go(s.pages.pop()||'desk',false,false)
}
