const pageBody = (html,css='')=>`<div class="pageScroll" data-scroll="${s.page}"><article class="sheet ${css}">${html}</article></div>`
const heading = (title,sub='',tools='')=>`<div class="pageHeading line"><div class="grow"><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>${tools}</div>`
function deskGroups(){
  const rows=[
    ['Needs you', [
      !s.question&&['dock','Camera lock after docking?','Question'],
      !s.answer&&!s.stopped.child&&['thread','Test trackpad zoom needs Chromium · 2 children','Approval']]],
    ['Failed checks', !s.fixed?[['connect','Reconnect test · expected 1 session, received 2','1 failed']]:[]],
    ['Ready to review',[
      !(s.review.A&&s.review.B)&&['receipt',s.checked?'2 attempts · B changed a test':'2 attempts · B changed a test · 1 stale check','Compare'],
      s.fixed&&!s.review.connect&&['connect','Reconnect test · one session restored','Passed']]],
    ['Running',[
      ['orbit','Testing multi-selection pivots','GPT-6.3'],
      ['light','Checking rack labels','Opus 4.6'],
      !s.woke&&['proxies','Follow-up for Anchor timeline zoom · '+s.trigger.toLowerCase(),'GPT-6.3'],
      (s.answer||s.stopped.child)&&['thread','Verifying zoom anchor','GPT-6.3'],
      (s.answer||s.stopped.child)&&!s.stopped.math&&['math','Anchor timeline zoom','GPT-5.4'],
      !s.stopped.child&&s.answer&&['child','Anchor timeline zoom','Sonnet 4.6'],
      s.question&&['dock','Refining the camera lock','Opus 4.6'],
      ...s.custom.map(id=>[id,'Working',inputFor(id).model])]]
  ]
  return rows.map(([name,items])=>[name,items.filter(item=>{
    if(!item||s.stopped[item[0]])return false
    const p=projectOf(isChild(item[0])?'thread':item[0])
    return s.bucket==='Both machines'||s.bucket===devices[projects[p][1]]
  })]).filter(([,rows])=>rows.length)
}
function desk(){
  const groups=deskGroups()
  let i=0
  const list=groups.map(([name,rows])=>`<section class="deskGroup">
    <h3>${name}<span>${rows.length}</span></h3>
    ${rows.map(([id,detail,status])=>{
      const index=i++, p=projects[projectOf(isChild(id)?'thread':id)]
      const symbol=id==='proxies'?'sync':id==='connect'&&s.fixed?'pass':activity(id)
      return btn('entry:'+id,`${icon(symbol)}<span class="grow"><b>${esc(threads[id][0])}</b><small class="trim">${esc(detail)}</small></span>
      <span class="deskStatus">${status}</span><span class="deskProject trim">${esc(p[0])}</span>
      <span class="deskDevice line">${device(p[1])}</span>
      <time>${threads[id][2]}</time>${icon('caret','fine')}`,'entry '+(s.selected===index?'current ':'')+(isChild(id)?'nested':''),'',`data-index="${index}"`)
    }).join('')}</section>`).join('')
  return pageBody(heading('Desk', '')+
    (list||`<div class="empty">${icon('desk')}<h3>All caught up</h3>Requests, checks and running threads will appear here.</div>`)+
    `<div class="disk">Worktrees · 8.4 GB of 40 GB on ZEDS-PC · 3.1 GB of 32 GB on MacBook Pro</div>`,'desk')
}
function receipt(){
  const a=s.attempt, b=a==='B'
  const fresh= s.checked
  const choice=(id,model,meta)=>btn('attempt:'+id,`<span class="line">${icon(s.attempt===id?'radio':'idle')}<b>${id} · ${model}</b></span><small>${meta}</small>`,'attempt','Act on attempt '+id,`aria-pressed="${a===id}"`)
  const result=(id,stale)=>btn('evidence:'+id,icon(stale?'clock':'pass')+(stale?'Stale':'Passed')+icon('caret','fine'),'evidence '+(stale?'accent':'ok'))
  const row=(label,v1,v2,css='')=>`<div class="matrixRow ${css}"><div>${label}</div><div>${v1}</div><div>${v2}</div></div>`
  const changes=(id,files,plus,minus)=>btn('diff:'+id,`${files} files <span class="ok">+${plus}</span><span class="bad">−${minus}</span>${icon('caret','fine')}`,'evidence')
  return pageBody(heading('Prevent duplicate sends','Mythra Code · ZEDS-PC · Base <code>main @ 8c6d0fe</code>')+`
    <div class="matrix acting${a}">
      ${row('<strong>Compare attempts</strong>',choice('A','Codex GPT-6.3','3m 12s · Pro subscription'),choice('B','Claude Opus 4.6','4m 08s · $1.18 est.'),'topRow')}
      ${row('Changes from base',changes('A',2,18,7),changes('B',3,31,14))}
      ${row('Risk flags','No flags',btn('diff:B',icon('warning')+'Reconnect test removed','evidence bad'))}
      ${row('<strong>Mythra checks</strong><small>Observed on ZEDS-PC</small>','<span><code>4a40ef1</code> · Current</span>',fresh?'<span><code>ff9a823</code> · Current</span>':'<span><code>ca3481b</code> → <code>ff9a823</code></span>','band')}
      ${row('Reconnect replay<small>Base failed · 2 sends</small>',result('A',false)+'<small>1 send · exit 0 · 1.2s</small>',result('B',!fresh)+(fresh?'<small>1 send · exit 0 · 1.6s</small>':'<small>send.ts changed after the check</small>'),fresh?'landed':'')}
      ${row('Manual check<small>Resume after sleep</small>','Unverified','Unverified')}
      ${row('Agent says','“I pinned the request ID through reconnect.”','“I moved the retry guard into the queue.”','reports')}
    </div>
    <div class="receiptNote line">${icon('shield','fine')}A full-access agent could affect checks on this machine.${!fresh?btn('recheck',icon('sync')+'Recheck B','quiet'):''}</div>
    <div class="decision">
      <h3>${s.review[a]||'Act on attempt '+a} <small>${b?'Claude Opus 4.6':'Codex GPT-6.3'}</small></h3>
      <div class="line">${s.review[a]?btn('review:undo','Undo decision in demo','action'):['Keep','Request changes','Try another approach','Hand off','Discard'].map((name,i)=>btn('review:'+name,(i===0?icon('check'):'')+name,'action '+(i===0?'key':i===4?'bad':''))).join('')}</div>
    </div>`,'receipt')
}
function failed(){
  return pageBody(heading('Resume a lost session','Mythra Code · ZEDS-PC · Codex GPT-6.3')+
    `<h3>Mythra checks</h3><div class="setting line">${icon(s.fixed?'pass':'fail')}<strong class="grow">Reconnect after sleep</strong><code>6cb80fa</code>
      ${s.fixed?'Passed · exit 0 · 1.3s':'Failed · exit 1 · 1.4s'}</div>
      <pre class="sample">pnpm test session-reconnect

${s.fixed?'1 session restored':'Expected 1 active session\nReceived 2 sessions after wake'}</pre>
      <div class="line">${s.fixed?btn('mark','Mark reviewed','action key'):btn('fix',icon('sync')+'Recheck','action')}</div>`)
}
const setting = (title,sub,value,sym='')=>`<div class="setting line">${sym?icon(sym):''}<div class="grow"><b>${title}</b>${sub?`<small>${sub}</small>`:''}</div>${value}</div>`
const switchBtn=(action,on,name)=>btn(action,'','toggle',name,`role="switch" aria-checked="${!!on}"`)
function settings(){
  const isClaude=s.agent.startsWith('Claude'), name=isClaude?'Claude Code':'Codex'
  const isolated=s.isolated[name]
  const layer=(file,desc,detail)=>btn('layer:'+file,named('file',file)+`<small>${desc}</small><small>${detail}</small>`+icon('caret','fine'),'loadFile')
  return pageBody(heading('Providers & Agent Relay',host(),nav('appearance',icon('sun')+'Appearance'+icon('caret','fine'),'action'))+
    `<h3>Providers</h3>${['Codex','Claude Code'].map((p,i)=>setting(p,i?'Claude Max · Subscription':'ChatGPT Pro · Subscription',
    `<span class="line small">Isolated ${switchBtn('isolated:'+p,s.isolated[p],'Isolate '+p)}</span>`,i?'claude':'codex')).join('')}
    <h3 class="line">Agent Relay ${btn('sync',icon('sync')+'Sync now','quiet')}</h3>
    <div class="relayStatus">${['Configured','Helper installed','12 skills deployed','Synced '+s.sync].map((t,i)=>`<span class="line">${icon(i===3?'clock':'check')}${t}</span>`).join('')}</div>
    <h3 class="line" id="inspect">What this agent sees ${btn('provider',withArrow(icon(modelIcon(s.agent))+s.agent),'toolButton')}</h3>
    <p class="muted small">${esc(project())} · ${name} · ${isolated?'Isolated · global instructions and skills hidden':'Native configuration · no duplicate skills'}</p>
    <div class="loadList">${isolated?'':layer(isClaude?'~/.claude/CLAUDE.md':'~/.codex/AGENTS.md','Agent Relay · native','2.1 KB · 4cfad9b')}
    ${layer(isClaude?'./CLAUDE.md':'./AGENTS.md','Project · native','1.6 KB · 66b51fa')}
    ${isolated?'':layer(isClaude?'./CLAUDE.local.md':'./src/AGENTS.md','Local · native','480 B · 3fad98b')}
    ${btn('skills',named('layers',isolated?'Project skills':'Enabled skills')+'<small>Resolved by path</small><small>'+ (isolated?Number(config().skills[0]):config().skills.filter(Boolean).length)+' visible</small>'+icon('caret','fine'),'loadFile')}</div>`,'settingsPage')
}
const metrics = [
  ['OpenAI','GPT-6.3','Gecko Studio','Check proxy playback',18,314,121,48,5.24],
  ['Anthropic','Claude Opus 4.6','Mythra Code','Prevent duplicate sends',11,152,59,22,3.81],
  ['Anthropic','Claude Sonnet 4.6','Gecko Studio','Test trackpad zoom',14,210,88,34,2.72],
  ['OpenAI','GPT-5.4','Foliage','Orbit around selection',9,87,43,13,1.07]
]
function usage(){
  const multiplier = {'Today':.105,'Last 7 days':1,'Last 30 days':4.2,'This month':2.65}[s.range]
  const series = [1.08,2.43,1.72,3.11,1.22,1.93,1.35]
  const mode=['Provider','Model','Project','Thread']
  const group = Object.values(metrics.reduce((map,item)=>{
    const id=item[mode.indexOf(s.group)]
    map[id]??=[id,0,0,0,0,0]
    for(let i=1;i<6;i++) map[id][i]+=item[i+3]*multiplier
    return map
  },{}))
  const graph=s.range==='Last 7 days'?`<div class="graph">${series.map((v,i)=>`<div><small>$${v.toFixed(2)}</small><i style="height:${v*24}%"></i><small>${['Sun 13','Mon 14','Tue 15','Wed 16','Thu 17','Fri 18','Sat 19'][i]}</small></div>`).join('')}</div>`:''
  return pageBody(heading('Usage', 'API keys and subscriptions')+`
    <div class="cost line"><div><span>Estimated API cost</span><h1>$${(12.84*multiplier).toFixed(2)}</h1><small>USD · ${Math.round(52*multiplier)} turns</small></div>${graph}</div>
    <h3 class="line">API keys ${btn('budgets','Spending limits · '+(s.budget?'$'+s.budget:'Off')+icon('caret','fine'),'quiet')} ${btn('group',withArrow('By '+s.group.toLowerCase()),'toolButton')}</h3>
    <div class="meter figures">
    ${[ [s.group,'Turns','Input','Cached','Output','Estimate'],...group].map(([name,...nums],idx)=>`<div><span>${name}</span>${nums.map((n,i)=>`<span>${idx?(i===4?'$'+n.toFixed(2):Math.round(n)+(i?'k':'')):n}</span>`).join('')}</div>`).join('')}
    </div><p class="small muted">Estimates use the Dec 12 pricing table. Subscription activity is excluded.</p>
    <h3>Subscription limits</h3>
    ${['ChatGPT Pro','Claude Max'].map((name,i)=>setting(name,'Provider reported · resets in '+(i?'2h 16m':'1h 42m'),`<progress value="${i?38:62}" max="100"></progress>${i?38:62}% used`,i?'claude':'codex')).join('')}`,'usage')
}
