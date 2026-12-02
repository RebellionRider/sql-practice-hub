const CONFIG = window.SQL_HUB_CONFIG || {};
const API_URL = (CONFIG.APPS_SCRIPT_URL || '').trim();
const DEMO_QUESTIONS = [{
  question_id:'Q001', title:'Find employees earning more than their department average salary.',
  description:'You are given an EMPLOYEES table containing employee details, their department and salary. Return employees whose salary is greater than the average salary of their own department.',
  difficulty:'Intermediate', table_name:'EMPLOYEES',
  setup_sql:`CREATE TABLE employees (employee_id INTEGER PRIMARY KEY, name TEXT NOT NULL, dept_id INTEGER, salary REAL);\nINSERT INTO employees VALUES (101, 'John', 10, 50000);\nINSERT INTO employees VALUES (102, 'Sarah', 10, 70000);\nINSERT INTO employees VALUES (103, 'Mike', 20, 60000);\nINSERT INTO employees VALUES (104, 'David', 20, 40000);\nINSERT INTO employees VALUES (105, 'Priya', 10, 80000);`,
  simplified_explanation:'Imagine a company with employees in different departments. Each department has its own average salary.\n\nYour task is to:\n1. Calculate the average salary for each department.\n2. Compare each employee’s salary with the average for their department.\n3. Return only employees whose salary is higher than that average.\n\nYou still need to decide how to write the SQL query.',
  solution_sql:`SELECT e.employee_id,\n       e.name,\n       e.dept_id,\n       e.salary\nFROM employees e\nWHERE e.salary > (\n    SELECT AVG(e2.salary)\n    FROM employees e2\n    WHERE e2.dept_id = e.dept_id\n);`,
  solution_explanation:'The inner query calculates the average salary for the department of the current employee. The outer query compares each employee’s salary with that department average. Only employees whose salary is greater than the average are returned.\n\nThis is an example of a correlated subquery.', active:true, sort_order:1
}];

const $ = (id) => document.getElementById(id);
const screens = ['welcome-screen','practice-screen','solution-screen','empty-screen'];
let student = null, questions = [], questionIndex = 0, currentQuestion = null;
let db = null, SQLModule = null, editor = null, lastExecution = null, submitted = false, currentSubmission = null;
let toastTimer = null;

function showScreen(id){ screens.forEach(s => $(s).classList.toggle('hidden',s!==id)); }
function toast(message){ const el=$('toast'); el.textContent=message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),2800); }
function escapeHtml(value){ return String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function setConnection(online,label){ const el=$('connection-status'); el.classList.toggle('online',!!online); el.innerHTML=`<i></i>${escapeHtml(label)}`; }
function formatText(text){ return escapeHtml(text).replace(/\n/g,'<br>'); }

async function apiGetQuestions(){
  if(!API_URL) return DEMO_QUESTIONS;
  const response=await fetch(`${API_URL}?action=questions`,{method:'GET',redirect:'follow'});
  if(!response.ok) throw new Error(`Could not load questions (${response.status}).`);
  const payload=await response.json();
  if(!payload.success) throw new Error(payload.error || 'Could not load questions.');
  return payload.questions || [];
}
async function apiSubmit(data){
  if(!API_URL){
    const local={...data,submission_id:`DEMO-${Date.now()}`,timestamp:new Date().toISOString()};
    console.info('DEMO MODE: submission is not sent to Google Sheets.',local);
    return {success:true,submission_id:local.submission_id,solution_sql:currentQuestion.solution_sql,solution_explanation:currentQuestion.solution_explanation,demo:true};
  }
  const response=await fetch(API_URL,{method:'POST',redirect:'follow',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'submit',...data})});
  if(!response.ok) throw new Error(`Submission failed (${response.status}).`);
  const payload=await response.json();
  if(!payload.success) throw new Error(payload.error || 'Submission could not be saved.');
  return payload;
}

async function initEditor(){
  if(editor) return;
  const mount=$('editor-mount');
  const fallback=$('sql-fallback');
  const start='-- Write your SQL query here\\n';
  if(!fallback.value.trim()) fallback.value=start;
  fallback.classList.remove('hidden');

  // Keep the native textarea usable unless CodeMirror has loaded successfully.
  if(!fallback.dataset.listenerReady){
    fallback.addEventListener('input',()=>{lastExecution=null;$('execution-panel').classList.add('hidden');});
    fallback.dataset.listenerReady='true';
  }

  try{
    const [viewModule,stateModule,commandsModule,sqlModule,themeModule,languageModule]=await Promise.all([
      import('https://esm.sh/@codemirror/view@6.36.5'),
      import('https://esm.sh/@codemirror/state@6.5.2'),
      import('https://esm.sh/@codemirror/commands@6.8.1'),
      import('https://esm.sh/@codemirror/lang-sql@6.8.0'),
      import('https://esm.sh/@codemirror/theme-one-dark@6.1.2'),
      import('https://esm.sh/@codemirror/language@6.11.0')
    ]);
    const {EditorView,keymap,lineNumbers,highlightActiveLine,drawSelection}=viewModule;
    const {EditorState}=stateModule;
    const {defaultKeymap,history,historyKeymap,indentWithTab}=commandsModule;
    const {sql,SQLite}=sqlModule;
    const {oneDark}=themeModule;
    const {syntaxHighlighting,defaultHighlightStyle}=languageModule;

    editor=new EditorView({
      state:EditorState.create({
        doc:fallback.value || start,
        extensions:[
          lineNumbers(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          sql({dialect:SQLite}),
          oneDark,
          syntaxHighlighting(defaultHighlightStyle),
          keymap.of([...defaultKeymap,...historyKeymap,indentWithTab]),
          EditorView.lineWrapping,
          EditorView.updateListener.of(update=>{
            if(update.docChanged){
              lastExecution=null;
              $('execution-panel').classList.add('hidden');
            }
          })
        ]
      }),
      parent:mount
    });
    fallback.classList.add('hidden');
    $('editor-hint').textContent='CodeMirror 6 · SQL';
  }catch(error){
    editor=null;
    fallback.classList.remove('hidden');
    $('editor-hint').textContent='Basic SQL editor';
    console.warn('CodeMirror could not load. The built-in SQL editor is active.',error);
  }
}
function getQuery(){return editor?editor.state.doc.toString():$('sql-fallback').value;}
function setQuery(value){if(editor){editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:value}});}else{$('sql-fallback').value=value;}}
function resetEditor(){setQuery('-- Write your SQL query here\n');lastExecution=null;$('execution-panel').classList.add('hidden');$('submit-error').classList.add('hidden');}

async function initDatabase(question){
  if(!window.initSqlJs) throw new Error('The SQL engine did not load. Check your internet connection and refresh.');
  if(db){db.close();db=null;}
  const SQL=await window.initSqlJs({locateFile:file=>`https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/${file}`});
  SQLModule=SQL;
  db=new SQL.Database();
  db.run(question.setup_sql || '');
}
function renderSchema(){
  const tables=db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  if(!tables.length){$('schema-preview').innerHTML='<p class="muted">No sample tables were configured for this question.</p>';return;}
  let html='';
  tables[0].values.forEach(row=>{
    const table=row[0];
    const info=db.exec(`PRAGMA table_info("${String(table).replace(/"/g,'""')}")`);
    if(!info.length)return;
    html+=`<div style="font:600 9px var(--mono);color:#8fb1ff;margin:2px 0 7px">${escapeHtml(table.toUpperCase())}</div><table class="schema-table"><thead><tr><th>COLUMN</th><th>TYPE</th><th>KEY</th></tr></thead><tbody>`;
    info[0].values.forEach(col=>{html+=`<tr><td>${escapeHtml(col[1])}</td><td>${escapeHtml(col[2]||'—')}</td><td>${col[5]?'PRIMARY KEY':''}</td></tr>`;});
    html+='</tbody></table>';
  });
  $('schema-preview').innerHTML=html || '<p class="muted">No table schema available.</p>';
}
function renderQuestion(){
  currentQuestion=questions[questionIndex];submitted=false;lastExecution=null;currentSubmission=null;
  $('question-number').textContent=`QUESTION ${String(questionIndex+1).padStart(2,'0')}`;
  $('difficulty-badge').textContent=(currentQuestion.difficulty||'PRACTICE').toUpperCase();
  $('question-title').textContent=currentQuestion.title||'Untitled question';
  $('question-description').textContent=currentQuestion.description||'';
  $('table-name-label').textContent=currentQuestion.table_name||'PRACTICE DATA';
  $('simplified-content').innerHTML=formatText(currentQuestion.simplified_explanation||'A simplified explanation has not been added for this question.');
  $('simplified-box').classList.add('hidden');$('simplify-button').innerHTML='<span class="bulb-icon">✧</span> Simplify question <span class="button-chevron">⌄</span>';
  $('dont-know').checked=false;$('dont-know').disabled=false;$('submit-query').disabled=false;$('run-query').disabled=false;
  $('submit-query').textContent='Submit answer →';
  $('progress-text').textContent=`QUESTION ${questionIndex+1} OF ${questions.length}`;
  const pct=Math.round((questionIndex/questions.length)*100);$('progress-percent').textContent=`${pct}%`;$('progress-bar').style.width=`${pct}%`;
  $('footer-student').textContent=student?student.name:'';
  resetEditor();
  initDatabase(currentQuestion).then(renderSchema).catch(err=>{$('schema-preview').textContent=err.message;toast(err.message);});
}
function renderResults(result){
  const panel=$('execution-panel'),content=$('execution-content'),status=$('execution-status');panel.classList.remove('hidden');
  if(result.error){status.textContent='ERROR';status.style.color='var(--red)';content.innerHTML=`<div class="sql-error">${escapeHtml(result.error)}</div>`;return;}
  status.textContent='EXECUTED';status.style.color='var(--green)';
  if(!result.columns.length){content.innerHTML='<div class="result-note">Query executed successfully. No result set was returned (for example, a CREATE, INSERT or UPDATE statement).</div>';return;}
  const cols=result.columns;let html='<div style="overflow:auto"><table class="result-table"><thead><tr>'+cols.map(c=>`<th>${escapeHtml(c)}</th>`).join('')+'</tr></thead><tbody>';
  result.values.forEach(row=>{html+='<tr>'+row.map(v=>`<td>${escapeHtml(v===null?'NULL':v)}</td>`).join('')+'</tr>';});
  html+='</tbody></table></div>';
  html+=`<div class="result-note">${result.values.length} row(s) returned.</div>`;content.innerHTML=html;
}
function validateReadOnlyQuery(query){
  // Strip comments, string literals, and quoted identifiers before checking tokens.
  // This prevents a keyword inside a text value from triggering the safety check.
  const scrubbed = query
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""')
    .replace(/`(?:``|[^`])*`/g, '``')
    .replace(/\[(?:[^\]]|\]\])*\]/g, '[]');
  if(!/^\s*(SELECT|WITH)\b/i.test(scrubbed)){
    throw new Error('Only read-only SELECT queries and SELECT-based CTEs are allowed.');
  }
  if(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|ANALYZE|TRIGGER|VIEW|INDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(scrubbed)){
    throw new Error('This practice editor only allows read-only SELECT queries.');
  }
  const withoutFinalSemicolon = scrubbed.trim().replace(/;\s*$/, '');
  if(withoutFinalSemicolon.includes(';')) throw new Error('Run one SQL query at a time.');
}

function runQuery(){
  const query=getQuery().trim();
  if(!$('dont-know').checked && !query){toast('Write a SQL query before running it.');return;}
  if(!db || !SQLModule){toast('The practice database is still loading. Try again in a moment.');return;}
  let isolatedDb=null;
  try{
    validateReadOnlyQuery(query);
    // Run against a disposable copy. Even if a query bypassed the simple token
    // checks, it cannot mutate the question's persistent in-memory dataset.
    isolatedDb=new SQLModule.Database(db.export());
    const statements=isolatedDb.exec(query);
    if(!statements.length){lastExecution={columns:[],values:[],success:true};renderResults(lastExecution);}
    else{
      const last=statements[statements.length-1];
      lastExecution={columns:last.columns||[],values:last.values||[],success:true};
      renderResults(lastExecution);
    }
  }catch(error){lastExecution={error:error.message,success:false};renderResults(lastExecution);}
  finally{if(isolatedDb)isolatedDb.close();}
}
async function submitAnswer(){
  $('submit-error').classList.add('hidden');
  const dontKnow=$('dont-know').checked,query=dontKnow?'':getQuery().trim();
  if(!dontKnow&&!query){toast('Write a query or select “I don’t know”.');return;}
  if(!dontKnow&&lastExecution&&!lastExecution.success){toast('Fix the SQL error before submitting.');return;}
  $('submit-query').disabled=true;$('run-query').disabled=true;$('submit-query').textContent='Submitting...';
  const payload={student_name:student.name,student_email:student.email,question_id:currentQuestion.question_id,submitted_query:query,submission_status:dontKnow?'DONT_KNOW':'SUBMITTED',execution_status:dontKnow?'NOT_RUN':(lastExecution?(lastExecution.success?'SUCCESS':'ERROR'):'NOT_RUN')};
  try{
    const response=await apiSubmit(payload);
    submitted=true;currentSubmission={...payload,submission_id:response.submission_id};
    showSolution(response,dontKnow);
    if(response.demo)toast('Demo mode: connect Google Sheets to save real submissions.');
  }catch(error){
    $('submit-query').disabled=false;$('run-query').disabled=false;$('submit-query').textContent='Submit answer →';
    $('submit-error').textContent=`Submission could not be saved: ${error.message}. Please try again.`;$('submit-error').classList.remove('hidden');
  }
}
function showSolution(response,dontKnow){
  $('submission-heading').textContent=dontKnow?'That’s okay. Let’s learn from the solution.':'Answer submitted!';
  $('submission-subheading').textContent=API_URL?'Your response has been saved.':'Preview only: Google Sheets is not connected yet.';
  $('solution-title').textContent=currentQuestion.title;
  $('solution-intro').textContent='Here is the official solution and a breakdown of how it works.';
  $('solution-code').textContent=response.solution_sql||currentQuestion.solution_sql||'Solution has not been added yet.';
  $('solution-explanation').innerHTML=formatText(response.solution_explanation||currentQuestion.solution_explanation||'No explanation has been added yet.');
  $('summary-name').textContent=student.name;$('summary-email').textContent=student.email;$('summary-question').textContent=currentQuestion.question_id;$('summary-status').textContent=dontKnow?'I don’t know':'Submitted';
  $('next-question').textContent=questionIndex<questions.length-1?'Next question →':'Back to first question ↻';
  $('progress-percent').textContent='100%';$('progress-bar').style.width='100%';
  showScreen('solution-screen');
}

$('registration-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const name=$('student-name').value.trim(),email=$('student-email').value.trim().toLowerCase();
  if(!name||!email||!/^\S+@\S+\.\S+$/.test(email)){toast('Enter a valid name and email address.');return;}
  student={name,email};$('student-chip-name').textContent=name;$('student-initials').textContent=name.split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase();$('student-chip').classList.remove('hidden');
  $('footer-student').textContent=name;
  try{
    questions=await apiGetQuestions();
    questions=questions.filter(q=>q.active===true||String(q.active).toLowerCase()==='true'||q.active===undefined).sort((a,b)=>(Number(a.sort_order)||0)-(Number(b.sort_order)||0));
    if(!questions.length){showScreen('empty-screen');return;}
    questionIndex=0;renderQuestion();showScreen('practice-screen');await initEditor();
  }catch(error){toast(error.message);setConnection(false,'Connection issue');}
});
$('simplify-button').addEventListener('click',()=>{const box=$('simplified-box');box.classList.toggle('hidden');$('simplify-button').innerHTML=box.classList.contains('hidden')?'<span class="bulb-icon">✧</span> Simplify question <span class="button-chevron">⌄</span>':'<span class="bulb-icon">✧</span> Hide explanation <span class="button-chevron">⌃</span>';});
$('run-query').addEventListener('click',runQuery);
$('submit-query').addEventListener('click',submitAnswer);
$('clear-query').addEventListener('click',()=>{resetEditor();toast('Editor cleared.');});
$('dont-know').addEventListener('change',event=>{const checked=event.target.checked;$('run-query').disabled=checked;$('clear-query').disabled=checked;if(checked){setQuery('');lastExecution=null;$('execution-panel').classList.add('hidden');}else if(!getQuery().trim()){setQuery('-- Write your SQL query here\n');}});
$('next-question').addEventListener('click',()=>{if(questionIndex<questions.length-1){questionIndex++;renderQuestion();showScreen('practice-screen');}else{questionIndex=0;renderQuestion();showScreen('practice-screen');}});
$('copy-solution').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('solution-code').textContent);toast('Solution copied.');}catch{toast('Could not access clipboard in this browser.');}});
document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter'&&!$('practice-screen').classList.contains('hidden')){event.preventDefault();runQuery();}});

(async()=>{
  if(API_URL){setConnection(false,'Connecting to Google Sheets');try{await apiGetQuestions();setConnection(true,'Google Sheets connected');}catch(error){setConnection(false,'Google Sheets unavailable');console.error(error);}}
  else{setConnection(false,'Demo mode');}
})();
