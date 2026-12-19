const agents=['GPT-6.3','Claude Opus 4.6','Claude Sonnet 4.6','GPT-5.4']
const modelIcon = model => (model.startsWith('GPT')||model.startsWith('Codex'))?'codex':'claude'
function inputFor(id){
  return s.inputs[id]??={model:id==='child'?agents[2]:id==='math'?agents[3]:id==='new'?config().roles[0]:agents[0],
    access:id==='math'?'Read only':id==='new'?config().access:'Ask first',effort:'High'}
}
const busy = id => id!=='new'&&!s.stopped[id]&&(['thread','child','math','proxies','orbit','light','dock'].includes(id)||s.turns[id]?.length)
function compose(id){
  const {model,access,effort}=inputFor(id)
  const live=busy(id), empty=!s.drafts[id]?.trim()
  const children=id==='thread'?['math','child'].filter(c=>!s.stopped[c]).length:0
  const stop=children?`Stop (and ${children} ${children===1?'child':'children'})`:'Stop'
  const option=(field,label,sym)=>btn(field+':'+id,withArrow(icon(sym)+label),'quiet picker',field[0].toUpperCase()+field.slice(1)+' · '+label)
  const queue=s['queue'+id]??(id==='thread'?s.queue:'')
  return `<div class="composeWrap ${live?'busy':''} ${empty?'':'writing'}" data-compose="${id}">
    ${queue?`<div class="queued line">${icon('queue')}<strong>Queued</strong><span class="trim grow">${esc(queue)}</span>${ib('editQueue:'+id,'new','Edit queued message')}${ib('removeQueue:'+id,'close','Remove queued message')}</div>`:''}
    <div class="composer">
      ${s.attach[id]?btn('clearFile:'+id,named('file',esc(s.attach[id]))+icon('close'),'quiet'):''}
      <textarea data-draft="${id}" rows="${id==='new'?3:2}" aria-label="Message ${isChild(id)?threads[id][0]:'agent'}" placeholder="${id==='new'?'Describe a task or drop a file here…':live?'Steer or queue a follow-up…':'Send a message…'}">${esc(s.drafts[id]||'')}</textarea>
      <div class="composerTools">
        ${ib('attach:'+id,'plus','Attach a file')}<input type="file" hidden data-file="${id}">
        ${option('model',model,modelIcon(model))}${option('access',access,'shield')}${option('effort',effort,'effort')}
        <div class="grow"></div>
        ${s.mic===id?btn('mic:'+id,icon('mic')+'Listening…','quiet bad','Finish dictation'):ib('mic:'+id,'mic','Dictate')}
        ${live?btn('stop:'+id,icon('stop')+(children?`<span>${stop}</span>`:''),'quiet stopAgent',stop):''}
        ${live?btn('steer:'+id,'Steer','quiet steer',key+'Enter · Steer now'):''}
        ${btn('send:'+id,(live?'<span>Queue</span>':'')+icon('send'),'iconBtn key submit',live?'Enter to queue · '+key+'Enter to steer':'Send · Enter',empty?'disabled':'')}
      </div>
    </div>

  </div>`
}
function newThread(){
  const model=inputFor('new').model
  return `<div class="newThread"><div class="reading">
    ${logo}
    <h1>${btn('projects',withArrow(esc(project())),'newProject')}</h1>
    <div class="context line">${icon(projects[s.project][1]?'laptop':'monitor')}${host()}<span>·</span>
    ${btn('checkout',withArrow(icon('branch')+s.checkout+(s.checkout==='Project folder'?' on ':' from ')+s.branch),'quiet')}</div>
    ${compose('new')}
    <div class="line contextFoot">${btn('inspect',named('eye','What this agent sees'),'quiet')}<small class="grow"></small>${icon('approve')}${model.startsWith('GPT')?'ChatGPT Pro':'Claude Max'} subscription</div>
  </div></div>`
}
function workLog(id){
  const child=isChild(id), finished=!busy(id)
  const expanded=s['log'+id]
  const status=finished?'Stopped':id==='child'&&!s.answer?'Waiting for approval':id==='thread'&&!s.answer&&!s.stopped.child?'Waiting for approval':'Working'
  return `<div class="workLog">
    ${btn('log:'+id,icon(expanded?'down':'caret','fine')+`Work log <span>·</span> ${status} · ${child?'3 files read · 2 commands':'6 files read · 2 edits · 4 commands'} <span>·</span> ${child?'48s':'2m 16s'}`,'logToggle',status+' · Show work log',`aria-expanded="${!!expanded}"`)}
    ${expanded?`<div class="logBody stack">
      <span>Read <code>timeline.ts</code> and <code>zoom.test.ts</code></span>
      ${child?'':`<details><summary>Delegated Trace frame offsets to Codex · GPT-5.4</summary>Trace coordinate conversions in the shared checkout. Read only.</details>
      <details><summary>Delegated Test trackpad zoom to Claude Code · Sonnet 4.6</summary>Cover pinch gestures in an isolated worktree. Launch approved · Anthropic API key.</details>
      <span>Started Check proxy playback · independent thread</span>`}
      <pre>rg "scrollLeft" src/timeline
<a href="#file" data-do="source">src/timeline.ts:84</a>  scrollLeft = toPixels(anchor)</pre>
      <pre>pnpm test zoom
<span class="ok">8 passed</span> · exit 0</pre></div>`:''}
    </div>`
}
function roster(){
  const rows=['math','child'].map((id,index)=>{
    const [title]=threads[id]
    const stopped=s.stopped[id], pending=index&&!s.answer&&!stopped
    const status=stopped?'Stopped':pending?'Approval':'Working'
    const model=index?'Claude Sonnet 4.6':'Codex GPT-5.4'
    const scope=index?'Worktree · Ask first · API key':'Shared · Read only · Pro'
    return `<div class="agentRow ${id===s.page?'inspected':''}">
      ${btn('go:'+id,`<span class="name">${icon(index?'claude':'codex')}${title}</span><span class="model">${model}</span><span class="agentScope">${scope}</span><span class="agentState">${icon(activity(id),'fine')}${status}</span><time>${index?'48s':'1m 12s'}</time>`,'agentOpen',`Open ${title} · ${model} · ${scope} · Ctrl+click for full view`)}
      ${ib('agentMenu:'+id,'more',title+' actions')}
    </div>`
  }).join('')
  return `<section class="roster" aria-label="Managed sub-agents" aria-live="polite">
    ${btn('roster',icon('tree')+'Sub-agents'+icon(s.short?'caret':'down','fine'),'sectionToggle','',`aria-expanded="${!s.short}"`)}
    ${s.short?'':rows}</section>`
}
function proxyReport(){
  const action={'When checks pass':'Check playback','When it finishes':'Finish playback review','After 30 minutes':'Preview scheduled wake'}[s.trigger]
  return `<div class="proxy">
    <h3>Frame under the cursor</h3>
    <div class="trial"><span>Ten zoom steps</span><span>Source</span><span>Proxy</span><span>Drift</span></div>
    <div class="trial"><b>100% display scale</b><span>1,824</span><span>1,824</span><span class="ok">0 frames</span></div>
    <div class="trial"><b>150% display scale</b><span>1,824</span><span>${s.woke?'1,824':'Checking…'}</span><span>${s.woke?'0 frames':'—'}</span></div>
    ${follow('proxies')}
    <p class="small muted">${s.woke?'The launcher received the status and frame report.':'Verify the proxy stays on frame 1,824 at 150% scale.'}</p>
    ${s.woke?`<p class="line ok landed">${icon('pass')}Playback check passed</p>`:btn('checkProxy',icon('check')+action,'action')}
    </div>`
}
function follow(id){
  const origin=id==='thread', other=origin?'proxies':'thread'
  return `<div class="follow">
    <div class="line">${icon('sync')}<strong>${origin?'Follow-up':'Started by'}</strong>
      ${nav(other,origin?threads[other][0]+icon('arrow','fine'):icon('left','fine')+threads[other][0],'toThread')}
      ${btn('follow',withArrow(s.woke?'Result delivered':s.trigger),'quiet followTime')}</div>
    ${(s.followOpen||s.woke&&origin&&!s.hideResult)?`<div class="followDetail line"><span class="grow">${s.woke?'Anchor timeline zoom received the result · 0 frames of drift at 150%.':'Wake Anchor timeline zoom to verify drift at 150% scale.'}</span>${s.woke?'':btn('trigger','Change timing','quiet')}</div>`:''}
    </div>`
}
function approval(){
  if(s.answer||s.stopped.child) return `<p class="line resolved landed">${icon('shield')}${s.stopped.child&&!s.answer?'Request closed when the agent stopped.':s.answer+' · Chromium installation'}</p>`
  return `<section class="approval" tabindex="-1" aria-label="Approval requested by Test trackpad zoom">
    <div class="line">${icon('shield')}<strong>Approval required</strong><span class="by">Test trackpad zoom</span></div>
    <p>Install Chromium to replay the pinch gesture in a browser?</p>
    <pre>${icon('terminal','fine')} pnpm exec playwright install chromium</pre>
    ${s.scope?`<p class="scope">Claude Code · ZEDS-PC · isolated worktree<br>Downloads a browser to the Playwright cache outside this checkout.</p>`:''}
    <div class="line choices">${btn('allow',icon('check')+'Allow once','action key')}${btn('deny','Deny','action')}
      ${btn('scope',(s.scope?'Hide':'View')+' scope'+icon(s.scope?'down':'caret','fine'),'quiet')}</div>
  </section>`
}
function question(){
  if(s.question) return `<p class="resolved landed">${esc(s.question)} · Sent to the agent</p>`
  return `<section class="approval"><div class="line">${icon('question')}<strong>Question from Docking camera easing</strong></div>
  <p>Should the camera lock to the ship or keep following the berth?</p>
  <div class="line choices">${btn('answer:Lock to ship','Lock to ship','action key')}${btn('answer:Follow berth','Follow berth','action')}</div></section>`
}
const userText = text => `<div class="bubble">${esc(text)}</div>`
const author = (model,when='10:42 AM') => `<div class="author line">${icon(modelIcon(model))}<strong>${model}</strong><time>${when}</time></div>`
function transcript(id){
  if(id==='thread') return `${userText('Keep the frame under my cursor fixed as I zoom. Test with a trackpad, too.')}
    ${author('Codex · GPT-6.3')}${workLog(id)}
    <p class="response">I found the drift in <code>timeline.ts</code>. We round the scroll offset before scaling it. I moved rounding to the paint step, and the wheel tests now pass.</p>
    ${roster()}${follow(id)}${s.page==='child'&&!s.answer&&!s.stopped.child?btn('locate',icon('shield')+'Approval open in Test trackpad zoom'+icon('arrow'),'located'):approval()}`
  if(isChild(id)) return `${author(id==='child'?'Claude Sonnet 4.6':'Codex · GPT-5.4','10:43 AM')}
    <p class="response">${id==='child'?'A trackpad pinch arrives as a wheel event with Ctrl held down. I added a test that zooms ten times over the same frame.':'The drift starts when the old offset is rounded to a CSS pixel. At 150% scaling that can be nearly a frame over ten zoom steps.'}</p>
    ${workLog(id)}${id==='child'?approval():''}`
  return `${userText(samples[id]?.[0]||'')}${author(inputFor(id).model,id==='proxies'?'10:43 AM':'10:42 AM')}
    <p class="response">${esc(samples[id]?.[1]||'')}</p>
    ${id==='dock'?question():''}${id==='proxies'?proxyReport() :''}`
}
function conversation(id) {
  const child=isChild(id)
  const title=esc(threads[id]?.[0]||'New thread')
  return `<div class="timeline" data-scroll="${id}"><article class="reading">
    ${child?nav('thread',icon('left')+'Anchor timeline zoom','toThread'):''}
    <h1>${title}</h1>
    ${id==='thread'?btn('criterion',icon('pin')+'<strong>Done when</strong> '+esc(s.done),'criterion','Edit pinned criterion'):''}
    ${child?`<section class="brief"><strong>Delegated by Anchor timeline zoom · Depth 1</strong>
      <p>${id==='child'?'Verify pinch zoom keeps the frame under the cursor. Add a browser test in a separate worktree.':'Trace how scroll offsets become frame numbers. Report the first rounding error without editing files.'}</p>
      <small>${id==='child'?'Worktree · Ask first · Anthropic API key':'Shared checkout · Read only · ChatGPT Pro'}</small></section>`:''}
    ${transcript(id)}
    ${(s.turns[id]||[]).map(t=>userText(t)).join('')}
    ${s.stopped[id]?'<p class="muted resolved">Stopped by you</p>':''}
  </article></div>
  <footer class="reading">${compose(id)}</footer>`
}
function childPanel(){
  return `<header><strong class="grow line">${icon('tree')}Child thread</strong>${ib('promote','pop','Open in main view')}${ib('return','close','Close child · Esc')}</header>${conversation(s.page)}`
}
function workingPath(){
  if(['thread','math'].includes(focused()))return 'C:\\Gecko\\zoom-anchor'
  return config().location||((projects[s.project][1]?'/Users/morgan/Projects/':'C:\\Projects\\')+project())
}
function consolePanel(){
  const shell=s.page==='terminal'
  const example=focused()==='thread'&&s.command==='pnpm dev'
  const preflight=config().before?esc(config().before)+' · exit 0\n':''
  return `<header><strong class="line grow">${icon(shell?'terminal':'work')}${shell?'Terminal':'Run output'}</strong>
    ${shell?'<small>'+(projects[s.project][1]?'zsh':'PowerShell')+'</small>':ib('config','settings','Edit project commands')+ib('restart','sync','Restart command')+(s.server?ib('halt','stop','Stop command'):'')}
    ${ib('return','close','Hide panel · Esc')}</header>
    <div class="console" data-scroll="${s.page}">
    <div class="line muted">${icon('folder')}${esc(workingPath())}</div>
    ${shell&&focused()!=='thread'?`<pre>${esc(s.shellHistory[focused()]||'')}</pre>
    <label class="line mono"><span class="muted">${esc(workingPath())}&gt;</span><input id="shell" aria-label="Shell prompt" autocomplete="off"></label>`:
    shell?`<pre><span class="muted">PS ${esc(workingPath())}&gt;</span> git status -sb
## fix/zoom-anchor
 M <a href="#file" data-do="source">src/timeline.ts</a>
 M <a href="#file" data-do="source">tests/zoom.test.ts</a>

<span class="muted">PS ${esc(workingPath())}&gt;</span> pnpm test zoom

<span class="ok">✓</span> tests/zoom.test.ts (8 tests)  41ms

 Test Files   <span class="ok">1 passed</span> (1)
      Tests   <span class="ok">8 passed</span> (8)
   Duration   416ms
${esc(s.shellHistory[focused()]||'')}</pre>
    <label class="line mono"><span class="muted">PS ${esc(workingPath())}&gt;</span><input id="shell" aria-label="PowerShell prompt" autocomplete="off" spellcheck="false"></label>`:
    `<div class="line small">${icon(s.server?'pass':'stop')}${s.server?'Running':'Exited · code 0'} · Started by you at 10:44 AM</div>
    <pre>${preflight}<b>› ${esc(s.command)}</b>${example?`

<span class="muted">&gt; gecko-studio@0.9.2 dev
&gt; vite</span>

  <b class="ok">VITE v7.2.4</b>  ready in <b>284 ms</b>

  <span class="ok">➜</span>  Local   <a href="http://localhost:5173" target="_blank" rel="noopener">http://localhost:5173${icon('pop','fine')}</a>

<span class="muted">10:44:16</span> [vite] connected
<span class="muted">10:44:31</span> [vite] hmr update <a href="#file" data-do="source">/src/timeline.ts</a>`:'\n\n'+(s.server?'Watching '+esc(project())+' for changes…':'Stopped by you.')}</pre>`}
    </div>`
}
