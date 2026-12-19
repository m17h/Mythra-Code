const defaults={mode:'System',accent:'orange',font:'native',code:'native',density:'standard'}
let prefs={...defaults}
try{Object.assign(prefs,JSON.parse(localStorage.getItem('astra-look')||'{}'))}catch{}
const scheme=matchMedia('(prefers-color-scheme: dark)')
function applyTheme(){
  s.theme=prefs.mode==='System'?(scheme.matches?'dark':'light'):prefs.mode.toLowerCase()
  Object.assign(document.documentElement.dataset,{...prefs,theme:s.theme})
  try{localStorage.setItem('astra-look',JSON.stringify(prefs))}catch{}
}
scheme.onchange=applyTheme
const globalText='Keep unrelated changes intact. Read the project instructions before editing.\nReport what you tested and any remaining risk.'
const projectText='Use pnpm for all workspace commands.\nKeep frame calculations in source time. Round only when painting.\nAdd a regression test for changes to timeline input.'
const skills=['Browser testing','Review changes','Release notes','UI inspection']
const roles=['Main','Reviewer','Tests']
const files=['Global · Agent Relay','AGENTS.md','CLAUDE.md','src/AGENTS.md']
const sections=['Instructions','Agents & skills','Checks & commands']
function makeConfig(){
  return {roles:[agents[0],agents[1],agents[2]],skills:[true,true,false,true],access:'Ask first',max:4,policy:'When checks pass',
    linked:false,docs:[globalText,projectText,'Read AGENTS.md before making edits.\nUse the browser testing skill for input changes.','Avoid adding DOM reads to the animation loop.'],
    check:'pnpm test',approved:true,command:'pnpm dev',before:'',preset:'Custom',trusted:true}
}
const configs={}
const initialConfig=makeConfig()
function blankSetup(){
  return {...makeConfig(),name:'Timeline Lab',source:0,location:'C:&#92;Projects&#92;timeline-lab'.replaceAll('&#92;','\\'),machine:0,
    docs:[globalText,'Use pnpm for workspace commands.\nAdd regression tests alongside changed code.','Read AGENTS.md before making changes.',''],trusted:false,approved:false}
}
Object.assign(s,{step:0,section:0,file:1,setup:blankSetup(),trigger:'When checks pass',savedPreset:null})
const config = () => s.page==='setup'?s.setup:(configs[s.project]??=structuredClone(initialConfig))
const field=(field,value,label,placeholder='',type='text')=>`<input type="${type}" data-field="${field}" aria-label="${esc(label)}" value="${esc(value)}" placeholder="${esc(placeholder)}">`
const selectBox=(key,values,value,label)=>`<select aria-label="${label}" data-choice="${key}">${values.map(v=>`<option ${String(value)===String(v)?'selected':''}>${esc(v)}</option>`).join('')}</select>`
const fieldLabel=(text,html)=>`<label class="stack field"><b>${text}</b>${html}</label>`
const segmented=(cmd,values,current)=>`<div class="segments">${values.map((v,i)=>btn(cmd+':'+i,v,i===current?'chosen':'','',`aria-pressed="${i===current}"`)).join('')}</div>`
const tabs=(cmd,values,current,label)=>`<div class="tabs" role="group" aria-label="${label}">${values.map((v,i)=>btn(cmd+':'+i,v,i===current?'chosen':'','',`aria-pressed="${i===current}"`)).join('')}</div>`
function instructions(c){
  const inherited=s.file===0
  return `<h3>Instruction layers</h3><div class="layersView">
    <div class="fileTree">${files.map((f,i)=>btn('file:'+i,icon(i===0?'relay':'file')+`<span>${f}<small>${['Read only','Project · Codex','Project · Claude Code','Folder override'][i]}</small></span>`,s.file===i?'active':'')).join('')}</div>
    <div class="instructionText stack"><div class="line">${icon(inherited?'relay':'file')}<b>${files[s.file]}</b><small>${inherited?'Managed in Agent Relay':c.linked&&s.file<3?'Linked':'Editable'}</small></div>
    <textarea data-instructions aria-label="Instructions" spellcheck="false" ${inherited?'readonly':''} placeholder="Add instructions for this layer…">${esc(c.docs[s.file])}</textarea></div>
    </div>${setting('Keep AGENTS.md and CLAUDE.md in sync','Use the same project instructions for both providers.',switchBtn('linkDocs',c.linked,'Link project files'))}`
}
function roleList(c){
  return `<h3 class="line">Default agents ${selectBox('preset',['Custom','Balanced','Subscription only',...(s.savedPreset?['My preset']:[])],c.preset,'Project preset')}</h3>
    ${roles.map((r,i)=>`<div class="setting role line"><b class="grow">${r}</b><span class="line">${icon(modelIcon(c.roles[i]))}${modelIcon(c.roles[i])==='codex'?'Codex':'Claude Code'}</span>${selectBox('role'+i,agents,c.roles[i],r+' model')}</div>`).join('')}`
}
function agentsForm(c){
  return roleList(c)+setting('Permissions','Children inherit this ceiling.',selectBox('access',['Read only','Ask first','Full access'],c.access,'Permissions'))+
    setting('Concurrent sub-agents','Maximum per parent',selectBox('max',[1,2,3,4,5,6],c.max,'Concurrent sub-agents'))+
    setting('Follow-up for new threads','Wake the launcher with the other thread’s status.',selectBox('policy',['When checks pass','When it finishes','After 30 minutes'],c.policy,'Follow-up policy'))+
    `<h3 class="line">Project skills ${btn('savePreset','Save as preset','quiet')}</h3><div class="skillGrid">${skills.map((name,i)=>`<label class="line"><input type="checkbox" data-skill="${i}" ${c.skills[i]?'checked':''}>${name}</label>`).join('')}</div>`
}
function commands(c){
  return `<h3>Checks</h3>
    ${fieldLabel('After each attempt',field('check',c.check,'Check command'))}
    ${setting('Approve this check',c.trusted?'Mythra records the result against the exact tree.':'Trust this project in the first step to enable execution.',switchBtn('approveCheck',c.approved,'Approve check'))}
    <h3>Run configuration</h3>
    ${fieldLabel('Before each run',field('before',c.before,'Before each run','Optional setup command'))}
    ${fieldLabel('Project command',field('command',c.command,'Saved command'))}
    <div class="line">${btn('suggest',icon('search')+'Find run command','action')}<small>Read-only suggestion · no installation or launch</small></div>`
}
function folder(c){
  return `<h2>Where does this project live?</h2>
    ${segmented('sourceType',['Existing folder','New folder','Git repository'],c.source)}
    ${fieldLabel('Machine',selectBox('machine',devices,devices[c.machine],'Machine'))}
    ${c.source===2?fieldLabel('Repository URL',field('repo',c.repo||'','Repository URL','https://github.com/…')):''}
    ${fieldLabel(c.source===0?'Project folder':'Destination folder',`<div class="line">${field('location',c.location,'Folder path')}${btn('browse','Browse…','action')}</div>`)}
    ${fieldLabel('Project name',field('name',c.name,'Project name'))}
    ${setting('Trust this folder','Allow approved checks and project commands to execute here.',switchBtn('trust',c.trusted,'Trust this folder'),'shield')}`
}
function setupPage(){
  const steps=['Folder','Instructions','Agents & skills','Commands'], c=s.setup
  return pageBody(heading(s.step?esc(c.name):s.rerun?'Review project setup':'Add a project')+`
    <div class="steps">${steps.map((label,i)=>btn('step:'+i,`<span>${s.visited.has(i)&&i!==s.step?icon('check','fine'):i+1}</span>${label}`,s.step===i?'here':s.visited.has(i)&&i!==s.step?'past':'')).join('')}</div>
    <div class="setupContent">${[folder,instructions,agentsForm,commands][s.step](c)}</div>
    <div class="line setupActions">${btn(s.step?'prev':'return',s.step?'Back':'Cancel','quiet')}<div class="grow"></div>
      ${btn('next',(s.step===3?(s.rerun?'Save project':'Create project'):'Continue')+icon('arrow'),'action key')}</div>`,'projectPage setup')
}
function projectPage(){
  const c=config()
  return pageBody(heading(esc(project()),host()+' · '+(c.trusted?'Trusted project':'Untrusted project'),btn('rerun',icon('sync')+'Review setup','action'))+
    tabs('section',sections,s.section,'Project settings')+
    (s.section===0?instructions(c)+setting('Agent configuration',c.roles.map((r,i)=>roles[i]+' · '+r).join('   /   '),btn('section:1','Configure'+icon('caret','fine'),'quiet')):s.section===1?agentsForm(c):commands(c))+
    `<div class="end saveRow">${btn('saveProject','Save changes','action key')}</div>`,'projectPage')
}
function appearance(){
  const pick=(field,labels,values)=>segmented('look-'+field,labels,values.indexOf(prefs[field]))
  return pageBody(heading('Appearance','Changes apply immediately on this device.',btn('resetLook','Reset defaults','quiet'))+
    `<h3>Theme</h3><div class="themes">${['System','Light','Dark'].map(mode=>btn('look-mode:'+mode,
      `<div class="mini">${(mode==='System'?['light','dark']:[mode.toLowerCase()]).map(t=>`<div class="preview ${t}"><i></i><i></i><i></i><i></i></div>`).join('')}</div><span class="line">${icon(prefs.mode===mode?'pass':'idle')}${mode}</span>`,prefs.mode===mode?'chosen':'')).join('')}</div>`+
    setting('Accent','Highlights decisions and the current selection.',`<div class="swatches line">${['orange','jade','violet'].map((id,i)=>btn('look-accent:'+id,prefs.accent===id?icon('check'):'','swatch '+id,['Mythra orange','Jade','Violet'][i])).join('')}</div>`)+
    setting('Interface font','Thread titles, messages and controls',pick('font',['System','Humanist','Classic'],['native','humanist','classic']))+
    setting('Code font','pnpm test -- zoom',pick('code',['System mono','Consolas','Courier'],['native','classic','type']))+
    setting('Density','Spacing between threads and sections',pick('density',['Compact','Standard','Relaxed'],['compact','standard','relaxed']))+
    `<div class="lookSample">${author('Codex · GPT-6.3')}<p>The zoom test passed on the first try.</p><pre>${icon('pass')}  tests/zoom.test.ts   8 passed</pre></div>`,'appearance')
}
