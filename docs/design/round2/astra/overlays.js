let noticeTimer, confirmAction
function notice(text){
  clearTimeout(noticeTimer)
  const el=$('#notice')
  el.textContent=text
  el.className='visible'
  noticeTimer=setTimeout(()=>el.className='',2300)
}
function openLayer(html,type=''){
  if(layer.open) layer.close()
  layer.className=type
  layer.removeAttribute('style')
  layer.innerHTML=html
  layer.showModal()
}
function modal(title,body,label,callback){
  confirmAction=callback
  openLayer(`<div class="stack modal">
    <div class="line"><h2>${esc(title)}</h2>${ib('dismiss','close','Close')}</div>${body}
    ${label?`<div class="end">${btn('dismiss','Cancel','quiet')}${btn('confirm',label,'action key')}</div>`:''}</div>`)
}
function menu(anchor,items){
  const rect=anchor.getBoundingClientRect()
  openLayer(items.map(([action,text,checked])=>btn(action,esc(text)+(checked?icon('check'):'') )).join(''),'menu')
  layer.style.left=Math.max(8,Math.min(innerWidth-layer.offsetWidth-12,rect.left))+'px'
  layer.style.top=Math.max(8,rect.bottom+layer.offsetHeight+12<innerHeight?rect.bottom+5:rect.top-layer.offsetHeight-5)+'px'
}
function choices(anchor,action,options,current){
  menu(anchor,options.map((text,i)=>[action+':'+i,text,current===text]))
}
function palette(){
  openLayer(`<div class="searchBox line">${icon('search')}<input type="search" placeholder="Find a thread, project or command…" aria-label="Find a thread, project or command" autofocus><kbd>Esc</kbd></div><div class="searchResults"></div>`)
  const input=layer.querySelector('input')
  function filter(){
    const list=[
      ['go:desk','desk','Desk','Home'],['go:new','new','New thread',key+'N'],['go:setup','plus','Add project',''],
      ...Object.entries(threads).map(([id,[title,sym]])=>['go:'+id,sym,title,isChild(id)?'Child · Gecko Studio':projects[projectOf(id)][0]]),
      ...projects.map(([name],i)=>['project:'+i,'folder',name,'Project settings']),
      ['go:usage','usage','Usage',''],['go:settings','settings','Settings',''],['go:appearance','sun','Appearance','']
    ]
    layer.querySelector('.searchResults').innerHTML=list.filter(([, ,name,desc])=>(name+' '+desc).toLowerCase().includes(input.value.trim().toLowerCase())).map(([cmd,symbol,name,desc])=>
      btn(cmd,named(symbol,esc(name))+`<small>${esc(desc)}</small>`)).join('')||'<div class="empty"><h3>No matches</h3>Try a project or thread name.</div>'
  }
  input.oninput=filter
  filter()
}
function review(action){
  const a=s.attempt, stale=a==='B'&&!s.checked
  if(action==='undo'){delete s.review[a];draw();return}
  const text={
    'Keep':(stale?'This evidence is stale. Later edits stay uncommitted. ':'')+'Create a reviewed commit on mythra/reconnect-'+a+' only. The base branch and other attempt stay unchanged.',
    'Request changes':'Send feedback to attempt '+a+'.',
    'Try another approach':'Start at main @ 8c6d0fe in a new worktree with the original request and criteria.',
    'Hand off':'Continue from the current snapshot with an editable briefing.',
    'Discard':'Close this attempt and keep the other one. No files are deleted.'
  }[action]
  const other=['Hand off','Try another approach'].includes(action)
  const briefing=`Prevent duplicate sends on reconnect.\nDone when: resume sends once. Sign-off after sleep is open.\nTree: ${a==='A'?'4a40ef1':'ff9a823'} · ${a==='A'?2:3} changed files.\nReconnect replay: ${stale?'stale':'passed'}. ${a==='B'?'Test removed.':''}\nAgent says: ${a==='A'?'Pinned the request ID.':'Moved retry guard to queue.'}`
  modal(action+' · '+a,`<p>${text}</p>`+
    (other?fieldLabel('Target model',selectBox('reviewModel',agents,a==='A'?agents[1]:agents[0],'Target model'))+'<small>Subscription · 38% or more of the current window available</small>':'')+
    (action==='Hand off'?selectBox('reviewTree',['Same checkout','New worktree'],'Same checkout','Checkout'):'')+
    (action==='Hand off'||action==='Request changes'?`<textarea rows="6" placeholder="What should change?" aria-label="Briefing">${action==='Hand off'?briefing:''}</textarea>`:''),
    action==='Keep'&&stale?'Keep anyway':action,()=>{
      const feedback=layer.querySelector('textarea')?.value.trim()
      if(action==='Request changes'&&!feedback){notice('Enter feedback first');return}
      s.review[a]=({'Keep':stale?'Kept stale':'Kept','Discard':'Discarded','Hand off':'Handed off','Request changes':'Changes requested','Try another approach':'Started attempt C'})[action]
      if(other||feedback){
        const model=layer.querySelector('select')?.value||(a==='A'?agents[0]:agents[1])
        createThread(feedback||'Prevent duplicate sends on reconnect.',model,'Reconnect · '+(action==='Hand off'?a+'2':other?'C':a))
      }else finishDecision()
    })
}
function evidence(id) {
  const hash=id==='A'?'4a40ef1':s.checked?'ff9a823':'ca3481b'
  modal('Reconnect replay · '+id,`<p>Observed by Mythra on ZEDS-PC · tree <code>${hash}</code></p>
    <pre class="sample">pnpm test -- reconnect-replay
Base     2 sends   exit 1
${id}        1 send    exit 0   ${id==='A'?'1.2s':'1.6s'}</pre>
    <p>${id==='B'?'Removed test in reconnect.test.ts. '+(s.checked?'Current result.':'Evidence predates the change to send.ts. Current tree ff9a823.'):'The replay was run against the current tree. Manual sleep and resume still needs sign-off.'}</p>`)
}
function showDiff(id){
  modal('Changes since main · '+id,`<pre>src/send.ts
src/queue.ts
${id==='B'?'tests/reconnect.test.ts':''}</pre>
  <pre class="sample">${id==='B'?`tests/reconnect.test.ts · 84
<span class="bad">− it("sends once after reconnect", replay)</span>`:`src/send.ts · 34
<span class="bad">− await send(payload, newId())</span>
<span class="ok">+ await send(payload, pending.requestId)</span>`}</pre>
  <small>Excerpt · base 8c6d0fe</small>`)
}
function childInfo(id){
  const paid=id==='child'
  modal(threads[id][0],`<p>${paid?'Claude Sonnet 4.6 · High · Anthropic API key':'Codex GPT-5.4 · High · ChatGPT Pro subscription'}</p>
    <p>${paid?'Approved once · $0.24 estimated · no spending limits set':'Subscription · no API charge'}</p>
    <p>${paid?'Worktree · Ask first · C:&#92;Gecko&#92;trackpad':'Shared · Read only · C:&#92;Gecko&#92;zoom-anchor'}<br>Base 7a902bd · includes local edits<br>Depth 1 of 2 · Anchor timeline zoom · turn 1</p>
    <p>${paid?'Verify pinch zoom keeps the frame under the cursor.':'Locate the first rounding error in frame conversion.'}</p>`)
}
function projectActions(cmd,v,el){
  const c=config()
  switch(cmd){
    case 'project': s.project=Number(v);s.section=0;s.file=1;go('project');return
    case 'config':s.section=2;go('project');return
    case 'section':s.section=+v;break
    case 'file':s.file=+v;break
    case 'sourceType': c.source=+v;break
    case 'browse':menu(el,(c.machine?['/Users/morgan/Projects/timeline-lab','/Users/morgan/Projects/studio']:['C:\\Projects\\timeline-lab','D:\\Work\\audio-tools']).map((path,i)=>['folderPath:'+i,path]));return
    case 'folderPath': c.location=el.textContent;c.name=v==='1'?(c.machine?'Studio':'Audio Tools'):'Timeline Lab';break
    case 'trust':c.trusted=!c.trusted;if(!c.trusted)c.approved=false;break
    case 'approveCheck':if(!c.trusted){notice('Trust this project in Folder first');return} c.approved=!c.approved;break
    case 'linkDocs':
      if(c.linked){c.linked=false;break}
      modal('Use the same instructions?',`<p>Pick the file to keep. This replaces the other project file. Global and folder rules stay separate.</p>${selectBox('linkSource',files.slice(1,3),files[s.file],'Source file')}`,'Link files',()=>{
        c.linked=true;c.docs[1]=c.docs[2]=c.docs[files.indexOf(layer.querySelector('select').value)]
        draw()
      });return
    case 'step':s.step=+v;break
    case 'prev':s.step--;break
    case 'next':
      if(!c.name.trim()||!c.location.trim()||(c.source===2&&!c.repo?.trim())){s.step=0;notice('Complete the project name, path and source');break}
      if(s.step<3){s.visited.add(s.step);s.step++;break}
      if(s.rerun)projects[s.project].splice(0,2,c.name,c.machine)
      else s.project=projects.push([c.name,c.machine,[]])-1
      configs[s.project]=structuredClone(c);s.step=0;s.visited.clear();s.setup=blankSetup()
      delete s.inputs.new
      go(s.rerun?'project':'new');s.rerun=false;notice('Project ready · '+c.name);return
    case 'rerun':
      s.step=0;s.visited.clear();s.rerun=true;s.setup={...blankSetup(),...structuredClone(c),name:project(),machine:projects[s.project][1],location:c.location||'C:\\Projects\\'+project()};go('setup');return
    case 'suggest':modal('Suggested project command','<p>GPT-6.3 · ChatGPT Pro · read-only</p><pre>pnpm dev</pre><p>The dev script in package.json starts Vite. No setup command required.</p>','Use suggestion',()=>{c.command='pnpm dev';c.before='';draw()});return
    case 'saveProject':s.command=c.command;delete s.inputs.new;notice('Changes saved to '+project());break
    case 'savePreset':s.savedPreset=structuredClone({roles:c.roles,access:c.access,skills:c.skills,policy:c.policy,max:c.max});c.preset='My preset';notice('My preset is available to every project');break
    case 'resetLook':prefs={...defaults};break
    case 'look-mode':prefs.mode=v;break
    case 'look-accent':prefs.accent=v;break
    case 'look-font':prefs.font=['native','humanist','classic'][v];break
    case 'look-code':prefs.code=['native','classic','type'][v];break
    case 'look-density':prefs.density=['compact','standard','relaxed'][v];break
    default:return
  }
  draw()
  if(['prev','next','step','section'].includes(cmd)) $('.pageScroll').scrollTop=0
}
