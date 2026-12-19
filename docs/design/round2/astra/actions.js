s.shellHistory={}
s.visited=new Set()
if(projectOf(initial)!==-1) s.project=projectOf(initial)
if(isChild(initial)){s.childName=initial;s.children=true}
if(s.page==='agents'){s.page='project';s.section=1}
if(['instructions','roles','commands'].includes(s.page)){
  s.step=['instructions','roles','commands'].indexOf(s.page)+1
  s.page='setup';s.setup.trusted=true
  for(let n=0;n<s.step;n++)s.visited.add(n)
}
if(s.page==='follow'){s.page='thread';s.followOpen=true}
draw()

function createThread(text,model,title){
  const id='draft'+(s.custom.length+1)
  threads[id]=[title||text.slice(0,40),'work','now']
  projects[s.project][2].unshift(id)
  samples[id]=[text,'I’m checking the project instructions and the relevant files.']
  s.inputs[id]={...inputFor('new'),model}
  s.turns[id]=[]
  s.custom.push(id)
  s.folded.delete(String(s.project))
  s.folded.delete('host'+projects[s.project][1])
  go(id)
  const row=$('.threadRow.active')
  row?.scrollIntoView({block:'nearest'})
  row?.classList.add('landed')
}
function send(id,steer=false){
  const text=s.drafts[id]?.trim()
  if(!text)return
  s.drafts[id]=''
  if(id==='new'){createThread(text,inputFor(id).model);return}
  if(busy(id)&&!steer){
    const prev=s['queue'+id]??(id==='thread'?s.queue:'')
    s['queue'+id]=(prev?prev+' · ':'')+text
    draw()
    notice('Queued for the next turn')
  } else {
    const live=busy(id)
    s.stopped[id]=false
    ;(s.turns[id]??=[]).push(text)
    draw()
    const el=$('[data-scroll="'+id+'"]')
    el.scrollTop=el.scrollHeight
    notice(live?'Steered '+threads[id][0]:'Message sent')
  }
  $('[data-draft="'+id+'"]')?.focus()
}
function finishDecision(){
  if(s.fromDesk){
    const length=deskGroups().flatMap(([,items])=>items).length
    s.selected=Math.max(0,Math.min(s.selected,length-1))
    go('desk',true,false)
    $('.current')?.scrollIntoView({block:'nearest'})
  } else draw()
}
function stopAgent(id){
  const stop=()=>{
    s.stopped[id]=true
    if(id==='thread'){s.stopped.math=s.stopped.child=true}
    draw()
  }
  if(id==='thread'&&(!s.stopped.math||!s.stopped.child))modal('Stop this thread and its children?',
    '<p>Active sub-agents will stop. Check proxy playback is independent and will continue.</p>','Stop work',stop)
  else stop()
}
const menus={
  projects:()=>projects.map(([title,host])=>title+' · '+devices[host]),
  provider:()=>agents, model:()=>agents, access:id=>isChild(id)?id==='math'?['Read only']:['Read only','Ask first']:['Read only','Ask first','Full access'],
  effort:()=>['Low','Medium','High','Max'],trigger:()=>['When checks pass','When it finishes','After 30 minutes'],
  range:()=>['Today','Last 7 days','Last 30 days','This month'],hosts:()=>['Both machines',...devices],
  group:()=>['Provider','Model','Project','Thread'],checkout:()=>['New worktree from main','New worktree from develop','Project folder on main']
}
function pick(cmd,v,el,index){
  const input=['access','effort','model'].includes(cmd)
  const key={hosts:'bucket',provider:'agent'}[cmd]||cmd
  const options=menus[cmd](v)
  if(index===undefined){
    const current=cmd==='projects'?options[s.project]:input?inputFor(v)[cmd]:s[key]
    choices(el,'choose:'+cmd+':'+v,options,current);return
  }
  if(cmd==='projects'){s.project=+index;delete s.inputs.new}
  else if(cmd==='checkout'){s.checkout=index==='2'?'Project folder':'New worktree';s.branch=index==='1'?'develop':'main'}
  else if(input)inputFor(v)[cmd]=options[index]
  else {s[key]=options[index];if(cmd==='hosts')s.selected=0}
  draw()
}
function act(el,e){
  const [cmd,v='',id,idx]=el.dataset.do.split(':')
  if(cmd==='confirm'){layer.close();confirmAction?.();return}
  if(layer.open)layer.close()
  if(Object.hasOwn(menus,cmd)){pick(cmd,v,el);return}
  switch(cmd){
    case 'choose':pick(v,id,el,idx);return
    case 'dismiss':return
    case 'go':
      if(v==='setup'&&s.rerun){s.step=0;s.rerun=false;s.setup=blankSetup()}
      if(isChild(v)&&(e.ctrlKey||e.metaKey)){s.childName=v;go('fullchild');return}
      go(v);return
    case 'promote':go('fullchild');return
    case 'return':back();return
    case 'palette':palette();return
    case 'fold':if(s.folded.has(v))s.folded.delete(v);else s.folded.add(v);break
    case 'navigator':if((secondary()&&narrow.matches)||compact.matches)s.drawer=!s.drawer;else s.hidden=!s.hidden;break
    case 'children':s.children=!s.children;break
    case 'entry':
      s.selected=+el.dataset.index
      document.querySelectorAll('.entry').forEach(row=>row.classList.toggle('current',row===el))
      if(v==='dock'||(v==='thread'&&!s.answer&&!s.stopped.child)){
        s.fromDesk=true
        modal(threads[v][0],v==='thread'?approval():question());return
      }
      go(v,true);return
    case 'log':s['log'+v]=!s['log'+v];break
    case 'locate':$('aside .approval')?.focus({focusVisible:true});return
    case 'roster':s.short=!s.short;break
    case 'follow':if(s.woke&&focused()==='thread')s.hideResult=!s.hideResult;else s.followOpen=!s.followOpen;break
    case 'criterion':modal('Done when',`<textarea rows="3" aria-label="Done when">${esc(s.done)}</textarea><small>Editing creates a new version for all attempts.</small>`,'Save criterion',()=>{s.done=layer.querySelector('textarea').value.trim()||s.done;draw()});return
    case 'agentMenu': menu(el,[['go:'+v,'Open child'],['childNotice:'+v,'Launch details'],['stop:'+v,'Stop child']]);return
    case 'childNotice':childInfo(v);return
    case 'threadMenu':menu(el,[['inspect','What this agent sees'],['project:'+s.project,'Project settings'],['config','Edit saved commands']]);return
    case 'output':
      if(!config().trusted){notice('Trust this project in setup first');return}
      if(!config().command){s.section=2;go('project');return}
      s.command=config().command;s.server=true;go('run');return
    case 'terminal':if(s.page==='terminal')back();else{go('terminal');$('#shell')?.focus()}return
    case 'source':modal('Open in editor',`<p>${esc(el.textContent)}</p><p>The desktop app would open this file in your configured editor.</p>`);return
    case 'halt':s.server=false;break
    case 'restart':s.server=true;notice('Command restarted');break
    case 'scope':s.scope=!s.scope;if(s.page==='desk'){modal(threads.thread[0],approval());return}break
    case 'allow':case 'deny':s.answer=cmd==='allow'?'Allowed once':'Denied';finishDecision();return
    case 'answer':s.question=v;finishDecision();return
    case 'steer':send(v,true);return
    case 'send':send(v,e.ctrlKey||e.metaKey);return
    case 'stop':stopAgent(v);return
    case 'editQueue':modal('Edit queued message',`<textarea rows="3" aria-label="Queued message">${esc(s['queue'+v]??s.queue)}</textarea>`,'Save',()=>{s['queue'+v]=layer.querySelector('textarea').value.trim();draw()});return
    case 'removeQueue':s['queue'+v]='';break
    case 'attach':$('[data-file="'+v+'"]').click();return
    case 'clearFile':delete s.attach[v];break
    case 'mic':
      if(s.mic===v){
        s.mic=''
        const area=$('[data-draft="'+v+'"]')
        area.setRangeText('Check the last frame too.',area.selectionStart,area.selectionEnd,'end')
        s.drafts[v]=area.value
      }else{s.mic=v;notice('Demo dictation · tap the mic to insert sample text')}
      break
    case 'checkProxy':case 'fix':case 'recheck':
      el.disabled=true;el.textContent='Checking…'
      setTimeout(()=>{
        if(cmd==='checkProxy'){s.woke=true;s.followOpen=false;s.stopped.proxies=true}
        if(cmd==='fix')s.fixed=true
        if(cmd==='recheck')s.checked=true
        draw();if(cmd!=='checkProxy')notice('Check passed · current tree')
      },650);return
    case 'mark':s.review.connect=true;finishDecision();return
    case 'attempt':s.attempt=v;break
    case 'review':review(v);return
    case 'evidence':evidence(v);return
    case 'diff':showDiff(v);return
    case 'inspect':s.agent=inputFor(s.page==='new'?'new':focused()).model;go('settings');$('#inspect').scrollIntoView({block:'nearest'});return
    case 'sync':s.sync='just now';notice('Relay synced · 12 skills · no conflicts');break
    case 'isolated':s.isolated[v]=!s.isolated[v];break
    case 'layer':modal(v,`<pre>${esc(config().docs[v.startsWith('~')?0:v.includes('src/')||v.includes('local')?3:v.includes('CLAUDE')?2:1])}</pre>`);return
    case 'skills':modal('Resolved skills',skills.map((skill,i)=>config().skills[i]&&(!s.isolated[modelIcon(s.agent)==='codex'?'Codex':'Claude Code']||i===0)?setting(skill,(i?'Relay · ~/skills/':'Project · ./skills/')+skill.toLowerCase().replace(' ','-'),'<small>Native · '+(i?'Manual':'Auto')+'</small>'):'').join('')||'<p>No enabled skills</p>');return
    case 'budgets':modal('Daily API spending limit',`<p>Warn at 80% and pause new paid turns at the limit. Leave empty to turn off.</p>${fieldLabel('USD per day',field('budget',s.budget||'','Daily API limit','Off','number'))}`,'Save',()=>{s.budget=Math.max(0,Number(layer.querySelector('input').value));draw()});return
    default:projectActions(cmd,v,el);return
  }
  draw()
}
document.addEventListener('click',e=>{
  if(e.target===layer&& (e.clientX<layer.offsetLeft||e.clientY<layer.offsetTop||e.clientX>layer.offsetLeft+layer.offsetWidth||e.clientY>layer.offsetTop+layer.offsetHeight)){
    layer.close();return
  }
  const el=e.target.closest('[data-do]')
  if(!el)return
  e.preventDefault()
  const focused=document.activeElement===el&&el.matches(':focus-visible')
  act(el,e)
  if(focused&&!layer.open&&!el.isConnected) document.querySelector('[data-do="'+CSS.escape(el.dataset.do)+'"]')?.focus({preventScroll:true})
})
document.addEventListener('input',({target:t})=>{
  const data=t.dataset, c=config()
  if(data.draft){
    s.drafts[data.draft]=t.value
    const form=t.closest('.composeWrap')
    form.classList.toggle('writing',!!t.value.trim())
    form.querySelector('.submit').disabled=!t.value.trim()
    if(busy(data.draft)) t.placeholder='Enter to queue · '+key+'Enter to steer'
  }
  if(data.field&&!layer.open){
    c[data.field]=t.value
    if(data.field==='check'&&c.approved){c.approved=false;$('[data-do="approveCheck"]').setAttribute('aria-checked','false')}
  }
  if('instructions' in data && s.file!==0){
    c.docs[s.file]=t.value
    if(c.linked&&s.file<3)c.docs[1]=c.docs[2]=t.value
  }
})
document.addEventListener('change',({target:t})=>{
  const {file,skill,choice}=t.dataset, c=config(), val=t.value
  if(layer.open)return
  if(file&&t.files[0])s.attach[file]=t.files[0].name
  else if(skill)c.skills[+skill]=t.checked
  else if(choice==='machine'){c.machine=t.selectedIndex;c.location=c.machine?'/Users/morgan/Projects/timeline-lab':blankSetup().location}
  else if(choice?.startsWith('role')){c.roles[+choice.slice(-1)]=val;c.preset='Custom'}
  else if(choice==='preset'){
    c.preset=val
    if(val==='My preset')Object.assign(c,structuredClone(s.savedPreset))
    if(val==='Balanced')c.roles=makeConfig().roles
    if(val==='Subscription only')c.roles=[agents[0],agents[3],agents[0]]
  }
  else if(choice)c[choice]=val
  else return
  draw()
  if(choice)$('[data-choice="'+choice+'"]')?.focus({preventScroll:true})
})
function resizeSide(x){
  const navWidth=$('nav')?.offsetWidth||0
  app.style.setProperty('--size',Math.max(380,Math.min(innerWidth-x,innerWidth-navWidth-740))+'px')
}
app.onpointerdown=e=>{
  if(!e.target.matches('.grip'))return
  e.target.setPointerCapture(e.pointerId)
  e.target.onpointermove=ev=>resizeSide(ev.clientX)
  e.target.onlostpointercapture=()=>e.target.onpointermove=null
}
app.ondragover=e=>{if(e.target.closest('.composeWrap'))e.preventDefault()}
app.ondrop=e=>{
  e.preventDefault()
  const id=e.target.closest('.composeWrap')?.dataset.compose
  if(id&&e.dataTransfer.files[0]){s.attach[id]=e.dataTransfer.files[0].name;draw()}
}
function shellSend(value){
  const reply={'pwd':workingPath(),'git status -sb':'## fix/zoom-anchor\n M src/timeline.ts\n M tests/zoom.test.ts','pnpm test zoom':'8 passed · 1 file','help':'Demo commands: pwd, git status -sb, pnpm test zoom'}
  s.shellHistory[focused()]=(s.shellHistory[focused()]||'')+'\n> '+value+'\n'+(Object.hasOwn(reply,value)?reply[value]:'Prototype shell · type help for sample commands')+'\n'
  draw();$('#shell').focus()
}
document.addEventListener('keydown',e=>{
  const ctrl=e.metaKey||e.ctrlKey, k=e.key.toLowerCase(), t=e.target
  if(layer.open){
    const buttons=[...layer.querySelectorAll('button')]
    if(k==='enter'&&t.type==='search'){e.preventDefault();buttons[0]?.click()}
    if(['arrowdown','arrowup'].includes(k)&&!t.matches('select,textarea')){
      e.preventDefault();buttons[(buttons.indexOf(t)+(k==='arrowdown'?1:-1)+buttons.length)%buttons.length]?.focus()
    }
    return
  }
  if(k==='escape'){e.preventDefault();if(s.mic){s.mic='';draw()}else if(s.drawer||secondary()||['appearance','project','setup','settings','receipt','connect','fullchild'].includes(s.page))back();else t.blur();return}
  if(ctrl&&k==='k'){e.preventDefault();palette();return}
  if(t.id==='shell'&&k==='enter'){e.preventDefault();shellSend(t.value.trim());return}
  if(t.dataset.draft&&k==='enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send(t.dataset.draft,ctrl);return}
  if(ctrl&&['n','1','b','\u0060'].includes(k)){
    e.preventDefault()
    if(k==='n')go('new')
    if(k==='1')go('desk')
    if(k==='b')$('[data-do="navigator"]').click()
    if(k==='\u0060')$('[data-do="terminal"]')?.click()
    return
  }
  if(t.matches('input,textarea,select'))return
  const down=k==='j'||k==='arrowdown', up=k==='k'||k==='arrowup'
  if(t.matches('.grip')&&k.startsWith('arrow')){
    e.preventDefault();resizeSide(t.getBoundingClientRect().x+(k==='arrowleft'?-24:24));return
  }
  if(t.closest('.roster')&&(down||up)){
    e.preventDefault()
    const roster=[...document.querySelectorAll('.agentOpen')]
    roster[(roster.indexOf(t)+(down?1:-1)+roster.length)%roster.length]?.focus()
  }
  if(s.page==='desk'&&!s.drawer){
    const rows=[...document.querySelectorAll('.entry')]
    if(!rows.length)return
    if(up||down){
      e.preventDefault()
      s.selected=(s.selected+(down?1:-1)+rows.length)%rows.length
      rows.forEach((r,i)=>r.classList.toggle('current',i===s.selected))
      rows[s.selected].focus()
    }
    if(k==='enter'&&!t.closest('button')){e.preventDefault();rows[s.selected]?.click()}
  }
})
narrow.onchange=compact.onchange=()=>{s.drawer=false;draw()}
window.onhashchange=()=>go(location.hash.slice(1)||'desk')
