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


const ADMIN_PREVIEW = (() => {
  const prefix = '#admin-preview=';
  const hash = window.location.hash || '';
  if (!hash.startsWith(prefix)) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(hash.slice(prefix.length)));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const preview = {
      question_id: String(parsed.question_id || 'DRAFT').slice(0, 80),
      title: String(parsed.title || '').slice(0, 300),
      description: String(parsed.description || '').slice(0, 3000),
      difficulty: String(parsed.difficulty || 'Practice').slice(0, 40),
      table_name: String(parsed.table_name || 'PRACTICE DATA').slice(0, 100),
      setup_sql: String(parsed.setup_sql || '').slice(0, 20000),
      simplified_explanation: String(parsed.simplified_explanation || '').slice(0, 3000),
      section_id: String(parsed.section_id || 'general').slice(0, 80),
      section_name: String(parsed.section_name || 'General').slice(0, 100),
      active: false,
      sort_order: Number(parsed.sort_order || 0)
    };
    // The draft data is carried in the URL fragment, which is not sent to GitHub.
    // Remove it from the visible address bar after reading it into memory.
    window.history.replaceState(null, document.title, window.location.pathname + window.location.search);
    if (!preview.title || !preview.description) return null;
    return preview;
  } catch (error) {
    console.warn('Could not read the admin preview payload.', error);
    return null;
  }
})();

const $ = (id) => document.getElementById(id);
const screens = ['welcome-screen','section-screen','question-list-screen','practice-screen','solution-screen','empty-screen'];
let student = null, questions = [], allQuestions = [], sections = [], currentSection = null, questionIndex = 0, currentQuestion = null;
let db = null, SQLModule = null, editor = null, lastExecution = null, submitted = false, currentSubmission = null, practiceHistory = [];
const attemptTrackedQuestions = new Set();
let toastTimer = null;
let questionCatalogPromise = null;

function showScreen(id){ screens.forEach(s => $(s).classList.toggle('hidden',s!==id)); }
function toast(message){ const el=$('toast'); el.textContent=message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),2800); }
function escapeHtml(value){ return String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function setConnection(online,label){ const el=$('connection-status'); el.classList.toggle('online',!!online); el.innerHTML=`<i></i>${escapeHtml(label)}`; }
function formatInlineMarkdown(value){
  let safe=escapeHtml(value);
  const codeTokens=[];
  safe=safe.replace(/`([^`\n]+)`/g,(_,code)=>{
    const token='\u0000'+codeTokens.length+'\u0000';
    codeTokens.push('<code>'+code+'</code>');
    return token;
  });
  safe=safe.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
  safe=safe.replace(/__(.+?)__/g,'<strong>$1</strong>');
  safe=safe.replace(/\*(?!\s)(.+?)(?<!\s)\*/g,'<em>$1</em>');
  safe=safe.replace(/\u0000(\d+)\u0000/g,(_,index)=>codeTokens[Number(index)]||'');
  return safe;
}

function formatText(value){
  const lines=String(value==null?'':value).replace(/\r\n?/g,'\n').split('\n');
  const blocks=[];
  let paragraph=[];
  let listType='';
  let listItems=[];
  let codeLines=null;

  const flushParagraph=()=>{
    if(paragraph.length){
      blocks.push('<p>'+formatInlineMarkdown(paragraph.join(' '))+'</p>');
      paragraph=[];
    }
  };
  const flushList=()=>{
    if(listItems.length){
      const tag=listType==='ol'?'ol':'ul';
      blocks.push('<'+tag+'>'+listItems.map(item=>'<li>'+formatInlineMarkdown(item)+'</li>').join('')+'</'+tag+'>');
      listItems=[];
      listType='';
    }
  };
  const flushTextBlocks=()=>{flushParagraph();flushList();};

  for(const rawLine of lines){
    const line=rawLine.trim();
    if(codeLines!==null){
      if(/^\`\`\`/.test(line)){
        blocks.push('<pre><code>'+escapeHtml(codeLines.join('\n'))+'</code></pre>');
        codeLines=null;
      }else{
        codeLines.push(rawLine);
      }
      continue;
    }
    if(/^\`\`\`/.test(line)){
      flushTextBlocks();
      codeLines=[];
      continue;
    }
    if(!line){
      flushTextBlocks();
      continue;
    }
    const heading=/^(#{1,3})\s+(.+)$/.exec(line);
    if(heading){
      flushTextBlocks();
      const level=heading[1].length+1;
      blocks.push('<h'+level+'>'+formatInlineMarkdown(heading[2])+'</h'+level+'>');
      continue;
    }
    const unordered=/^[-*]\s+(.+)$/.exec(line);
    const ordered=/^\d+[.)]\s+(.+)$/.exec(line);
    if(unordered||ordered){
      flushParagraph();
      const nextType=ordered?'ol':'ul';
      if(listType&&listType!==nextType)flushList();
      listType=nextType;
      listItems.push((unordered||ordered)[1]);
      continue;
    }
    const quote=/^>\s?(.*)$/.exec(line);
    if(quote){
      flushTextBlocks();
      blocks.push('<blockquote>'+formatInlineMarkdown(quote[1])+'</blockquote>');
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushTextBlocks();
  if(codeLines!==null)blocks.push('<pre><code>'+escapeHtml(codeLines.join('\n'))+'</code></pre>');
  return blocks.join('');
}

async function apiGetQuestions(){
  if(!API_URL){
    const demoQuestions=DEMO_QUESTIONS.map(q=>({...q,section_id:'general',section_name:'General'}));
    return {
      sections:[{section_id:'general',section_name:'General',active:true,sort_order:1,question_count:demoQuestions.length}],
      questions:demoQuestions
    };
  }
  const response=await fetch(`${API_URL}?action=questions`,{method:'GET',redirect:'follow'});
  if(!response.ok) throw new Error(`Could not load questions (${response.status}).`);
  const payload=await response.json();
  if(!payload.success) throw new Error(payload.error || 'Could not load questions.');
  if(!Array.isArray(payload.sections)||!Array.isArray(payload.questions)){
    throw new Error('Chapter information is not available yet. Please try again later.');
  }
  return {sections:payload.sections,questions:payload.questions};
}

function getQuestionCatalog(){
  // Load the question catalog once per page visit while the student reads
  // the sign-in screen, then reuse it after registration succeeds.
  if(!questionCatalogPromise){
    questionCatalogPromise=apiGetQuestions().catch(error=>{
      questionCatalogPromise=null;
      throw error;
    });
  }
  return questionCatalogPromise;
}

async function apiPostAction(payload){
  if(!API_URL) return {success:true,demo:true};
  const response=await fetch(API_URL,{method:'POST',redirect:'follow',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(payload)});
  if(!response.ok) throw new Error(`Request failed (${response.status}).`);
  const result=await response.json();
  if(!result.success) throw new Error(result.error||'The request could not be completed.');
  return result;
}
async function apiRegisterStudent(name,email){
  return apiPostAction({action:'register',student_name:name,student_email:email});
}
async function apiTrackPractice(name,email,questionId){
  return apiPostAction({action:'activity',student_name:name,student_email:email,question_id:questionId});
}

async function apiSubmit(data){
  if(ADMIN_PREVIEW) throw new Error('Submissions are disabled in admin preview mode.');
  if(!API_URL){
    const local={...data,submission_id:`DEMO-${Date.now()}`,timestamp:new Date().toISOString()};
    console.info('DEMO MODE: submission is not saved.',local);
    return {success:true,submission_id:local.submission_id,solution_sql:currentQuestion.solution_sql,solution_explanation:currentQuestion.solution_explanation,demo:true};
  }
  const response=await fetch(API_URL,{method:'POST',redirect:'follow',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'submit',...data})});
  if(!response.ok) throw new Error(`Submission failed (${response.status}).`);
  const payload=await response.json();
  if(!payload.success) throw new Error(payload.error || 'Submission could not be saved.');
  return payload;
}

function initEditor(){
  // Use the native textarea as the editor. This avoids any dependency on
  // third-party editor modules or CDN availability.
  editor=null;
  const fallback=$('sql-fallback');
  fallback.disabled=false;
  fallback.readOnly=false;
  fallback.hidden=false;
  fallback.removeAttribute('disabled');
  fallback.classList.remove('hidden');
  fallback.style.display='block';
  fallback.style.visibility='visible';
  fallback.style.pointerEvents='auto';
  fallback.tabIndex=0;
  if(!fallback.value.trim()) fallback.value='';
  if(!fallback.dataset.listenerReady){
    fallback.addEventListener('input',()=>{
      lastExecution=null;
      $('execution-panel').classList.add('hidden');
    });
    fallback.dataset.listenerReady='true';
  }
  $('editor-hint').textContent=String(currentQuestion?.setup_sql||'').trim()?'SQL editor':'Empty database · CREATE TABLE, INSERT, SELECT';
}
function getQuery(){return $('sql-fallback').value;}
function setQuery(value){
  const fallback=$('sql-fallback');
  fallback.value=value;
  fallback.disabled=false;
  fallback.readOnly=false;
}
function resetEditor(){setQuery('');lastExecution=null;$('execution-panel').classList.add('hidden');$('submit-error').classList.add('hidden');}

async function initDatabase(question){
  if(!window.initSqlJs) throw new Error('The SQL engine did not load. Check your internet connection and refresh.');
  if(db){db.close();db=null;}
  const SQL=await window.initSqlJs({locateFile:file=>`https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/${file}`});
  SQLModule=SQL;
  db=new SQL.Database();
  const setupSql=String(question.setup_sql||'').trim();
  if(setupSql) db.run(setupSql);
}
function renderSchema(){
  const tables=db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  if(!tables.length){const message=String(currentQuestion.setup_sql||'').trim()?'No sample tables were configured for this question.':'No sample database is provided. Create the required table(s) as part of this exercise.';$('schema-preview').innerHTML='<p class="muted">'+escapeHtml(message)+'</p>';return;}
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
function renderSectionChooser(){
  const host=$('student-sections');
  host.replaceChildren();
  const counts=new Map();
  allQuestions.forEach(q=>{
    const id=String(q.section_id||'general');
    counts.set(id,(counts.get(id)||0)+1);
  });
  const visibleSections=sections
    .filter(section=>(section.active===true||String(section.active).toLowerCase()==='true'))
    .filter(section=>(counts.get(String(section.section_id))||0)>0)
    .sort((a,b)=>(Number(a.sort_order)||0)-(Number(b.sort_order)||0)||String(a.section_name).localeCompare(String(b.section_name)));

  if(!visibleSections.length){
    showScreen('empty-screen');
    return;
  }

  visibleSections.forEach((section,index)=>{
    const sectionId=String(section.section_id);
    const count=counts.get(sectionId)||0;
    const card=document.createElement('button');
    card.type='button';
    card.className='chapter-card';
    const top=document.createElement('div');
    top.className='chapter-card-top';
    const marker=document.createElement('span');
    marker.className='chapter-index';
    marker.textContent='AVAILABLE CHAPTER';
    const total=document.createElement('span');
    total.className='chapter-count';
    total.textContent=count+' question'+(count===1?'':'s');
    top.append(marker,total);

    const title=document.createElement('h2');
    title.textContent=section.section_name;
    const description=document.createElement('p');
    description.textContent='Open this chapter to practise its SQL questions.';
    const footer=document.createElement('span');
    footer.className='chapter-open';
    footer.textContent='Open chapter';
    const arrow=document.createElement('span');
    arrow.textContent='→';
    footer.appendChild(arrow);
    card.append(top,title,description,footer);
    card.addEventListener('click',()=>openSection(sectionId));
    host.appendChild(card);
  });
  showScreen('section-screen');
}

function renderSectionQuestionList(){
  $('question-list-title').textContent=currentSection?currentSection.section_name:'Chapter';
  const host=$('section-questions');
  host.replaceChildren();
  questions.forEach((question,index)=>{
    const card=document.createElement('button');
    card.type='button';
    card.className='section-question-card';

    const number=document.createElement('span');
    number.className='section-question-number';
    number.textContent=String(index+1).padStart(2,'0');

    const main=document.createElement('span');
    main.className='section-question-main';
    const title=document.createElement('span');
    title.className='section-question-title';
    title.textContent=question.title||'Untitled question';

    const meta=document.createElement('span');
    meta.className='section-question-meta';
    const difficulty=document.createElement('span');
    difficulty.textContent=String(question.difficulty||'Practice');
    meta.appendChild(difficulty);
    if(question.table_name){
      const table=document.createElement('span');
      table.textContent='Table: '+question.table_name;
      meta.appendChild(table);
    }
    main.append(title,meta);

    const arrow=document.createElement('span');
    arrow.className='section-question-arrow';
    arrow.textContent='›';
    arrow.setAttribute('aria-hidden','true');

    card.append(number,main,arrow);
    card.setAttribute('aria-label','Open question '+(index+1)+': '+(question.title||'Untitled question'));
    card.addEventListener('click',()=>openQuestion(index));
    host.appendChild(card);
  });
  showScreen('question-list-screen');
}

async function openSection(sectionId){
  currentSection=sections.find(section=>String(section.section_id)===String(sectionId))||null;
  if(!currentSection || !(currentSection.active===true||String(currentSection.active).toLowerCase()==='true')){
    toast('This chapter is not available.');
    renderSectionChooser();
    return;
  }
  questions=allQuestions
    .filter(q=>String(q.section_id||'general')===String(sectionId))
    .filter(q=>q.active===true||String(q.active).toLowerCase()==='true'||q.active===undefined)
    .sort((a,b)=>(Number(a.sort_order)||0)-(Number(b.sort_order)||0));
  if(!questions.length){
    toast('This chapter has no published questions yet.');
    renderSectionChooser();
    return;
  }
  questionIndex=0;
  renderSectionQuestionList();
}

async function openQuestion(index){
  if(index<0||index>=questions.length) return;
  questionIndex=index;
  renderQuestion();
  showScreen('practice-screen');
  await initEditor();
}

function returnToQuestionList(){
  if(db){db.close();db=null;}
  lastExecution=null;
  renderSectionQuestionList();
}

function returnToSections(){
  if(db){db.close();db=null;}
  currentSection=null;
  questions=[];
  questionIndex=0;
  renderSectionChooser();
}

function renderQuestion(){
  currentQuestion=questions[questionIndex];submitted=false;lastExecution=null;currentSubmission=null;practiceHistory=[];
  $('practice-section-label').textContent=(currentSection&&currentSection.section_name)||currentQuestion.section_name||'SQL CHALLENGE';
  $('back-to-question-list').classList.toggle('hidden',!!ADMIN_PREVIEW);
  $('question-number').textContent=`QUESTION ${String(questionIndex+1).padStart(2,'0')}`;
  $('difficulty-badge').textContent=(currentQuestion.difficulty||'PRACTICE').toUpperCase();
  $('question-title').textContent=currentQuestion.title||'Untitled question';
  $('question-description').innerHTML=formatText(currentQuestion.description||'');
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
  if(!result.columns.length){content.innerHTML='<div class="result-note">'+escapeHtml(result.note||'Query executed successfully. No result set was returned.')+'</div>';return;}
  const cols=result.columns;let html='<div style="overflow:auto"><table class="result-table"><thead><tr>'+cols.map(c=>`<th>${escapeHtml(c)}</th>`).join('')+'</tr></thead><tbody>';
  result.values.forEach(row=>{html+='<tr>'+row.map(v=>`<td>${escapeHtml(v===null?'NULL':v)}</td>`).join('')+'</tr>';});
  html+='</tbody></table></div>';
  html+=`<div class="result-note">${escapeHtml(result.note||`${result.values.length} row(s) returned.`)}</div>`;content.innerHTML=html;
}
function scrubSqlForValidation(query){
  return query
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""')
    .replace(/`(?:``|[^`])*`/g, '``')
    .replace(/\[(?:[^\]]|\]\])*\]/g, '[]');
}
function assertSingleSqlStatement(scrubbed){
  const withoutFinalSemicolon=scrubbed.trim().replace(/;\s*$/, '');
  if(withoutFinalSemicolon.includes(';')) throw new Error('Run one SQL statement at a time.');
}
function validateReadOnlyQuery(query){
  const scrubbed=scrubSqlForValidation(query);
  if(!/^\s*(SELECT|WITH)\b/i.test(scrubbed)){
    throw new Error('Only read-only SELECT queries and SELECT-based CTEs are allowed for questions with a sample database.');
  }
  if(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|ANALYZE|TRIGGER|VIEW|INDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(scrubbed)){
    throw new Error('This question only allows read-only SELECT queries.');
  }
  assertSingleSqlStatement(scrubbed);
}
function validateCreateTableQuery(query){
  const scrubbed=scrubSqlForValidation(query);
  const statements=scrubbed.split(';').map(statement=>statement.trim()).filter(Boolean);
  if(!statements.length){
    throw new Error('Enter a CREATE TABLE statement before running your SQL.');
  }
  for(const statement of statements){
    if(/^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\b/i.test(statement)){
      continue;
    }
    if(/^INSERT\s+(?:OR\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\s+)?INTO\b/i.test(statement)){
      continue;
    }
    if(/^\s*(SELECT|WITH)\b/i.test(statement)){
      validateReadOnlyQuery(statement);
      continue;
    }
    throw new Error('For this CREATE TABLE exercise, use CREATE TABLE, INSERT INTO, and read-only SELECT statements only.');
  }
}
function validateStudentQuery(query){
  if(String(currentQuestion.setup_sql||'').trim()) validateReadOnlyQuery(query);
  else validateCreateTableQuery(query);
}

function runQuery(){
  const query=getQuery().trim();
  if(!$('dont-know').checked && !query){toast('Write a SQL query before running it.');return;}
  if(!db || !SQLModule){toast('The practice database is still loading. Try again in a moment.');return;}
  let isolatedDb=null;
  let savepointOpen=false;
  const attemptKey=String(student?.email||'').toLowerCase()+'|'+String(currentQuestion?.question_id||'');
  if(API_URL && student && currentQuestion && !attemptTrackedQuestions.has(attemptKey)){
    attemptTrackedQuestions.add(attemptKey);
    apiTrackPractice(student.name,student.email,currentQuestion.question_id).catch(error=>{
      attemptTrackedQuestions.delete(attemptKey);
      console.warn('Could not record practice activity.',error);
    });
  }
  try{
    validateStudentQuery(query);
    // Sample-data questions run in a disposable read-only copy. Empty-database
    // CREATE TABLE exercises use this student's in-memory workspace so tables
    // and inserted rows remain available between Run clicks. The workspace is
    // local to this question and is reset by initDatabase when the next question opens.
    const hasSampleSetup=!!String(currentQuestion.setup_sql||'').trim();
    isolatedDb=hasSampleSetup?new SQLModule.Database(db.export()):db;
    if(!hasSampleSetup){
      isolatedDb.exec('SAVEPOINT sql_hub_student_run');
      savepointOpen=true;
    }
    const statements=isolatedDb.exec(query);
    if(savepointOpen){
      isolatedDb.exec('RELEASE sql_hub_student_run');
      savepointOpen=false;
    }
    if(!statements.length){
      if(!String(currentQuestion.setup_sql||'').trim()){
        const tableList=isolatedDb.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
        const schemaRows=[];
        if(tableList.length){
          tableList[0].values.forEach(row=>{
            const tableName=String(row[0]);
            const info=isolatedDb.exec(`PRAGMA table_info("${tableName.replace(/"/g,'""')}")`);
            if(info.length) info[0].values.forEach(col=>schemaRows.push([tableName,col[1],col[2]||'',col[3]?'YES':'NO',col[5]?'YES':'NO']));
          });
        }
        lastExecution=schemaRows.length
          ? {columns:['TABLE','COLUMN','DATA TYPE','NOT NULL','PRIMARY KEY'],values:schemaRows,success:true,note:'CREATE TABLE / INSERT statement(s) executed successfully. Run a SELECT to inspect inserted rows. Review the created schema below.'}
          : {columns:[],values:[],success:true,note:'SQL executed successfully.'};
      }else{
        lastExecution={columns:[],values:[],success:true,note:'Query executed successfully. No result set was returned.'};
      }
      renderResults(lastExecution);
    }
    else{
      const last=statements[statements.length-1];
      lastExecution={columns:last.columns||[],values:last.values||[],success:true};
      renderResults(lastExecution);
    }
    if(!hasSampleSetup && lastExecution && lastExecution.success){
      const normalized=query.trim();
      if(normalized && practiceHistory[practiceHistory.length-1]!==normalized) practiceHistory.push(normalized);
    }
  }catch(error){
    if(savepointOpen && isolatedDb===db){
      try{isolatedDb.exec('ROLLBACK TO sql_hub_student_run');isolatedDb.exec('RELEASE sql_hub_student_run');}
      catch(rollbackError){console.warn('Could not roll back the failed practice script.',rollbackError);}
      savepointOpen=false;
    }
    lastExecution={error:error.message,success:false};
    renderResults(lastExecution);
  }
  finally{if(isolatedDb && isolatedDb!==db)isolatedDb.close();}
}
async function submitAnswer(){
  if(ADMIN_PREVIEW){toast('Submissions are disabled in admin preview mode.');return;}
  $('submit-error').classList.add('hidden');
  const dontKnow=$('dont-know').checked,editorQuery=dontKnow?'':getQuery().trim();
  const isEmptySetup=!String(currentQuestion.setup_sql||'').trim();
  const historyForSubmit=isEmptySetup?practiceHistory.slice():[];
  if(!dontKnow && editorQuery && historyForSubmit[historyForSubmit.length-1]!==editorQuery) historyForSubmit.push(editorQuery);
  const query=dontKnow?'':(isEmptySetup && historyForSubmit.length
    ? historyForSubmit.map(part=>part.trim().replace(/;+\s*$/,'')).filter(Boolean).join(';\n')+';'
    : editorQuery);
  if(!dontKnow&&!query){toast('Write a query or select “I don’t know”.');return;}
  if(!dontKnow&&lastExecution&&!lastExecution.success){toast('Fix the SQL error before submitting.');return;}
  $('submit-query').disabled=true;$('run-query').disabled=true;$('submit-query').textContent='Submitting...';
  const payload={student_name:student.name,student_email:student.email,question_id:currentQuestion.question_id,submitted_query:query,submission_status:dontKnow?'DONT_KNOW':'SUBMITTED',execution_status:dontKnow?'NOT_RUN':(lastExecution?(lastExecution.success?'SUCCESS':'ERROR'):'NOT_RUN')};
  try{
    const response=await apiSubmit(payload);
    submitted=true;currentSubmission={...payload,submission_id:response.submission_id};
    showSolution(response,dontKnow);
    if(response.demo)toast('Demo mode: submissions are not saved.');
  }catch(error){
    $('submit-query').disabled=false;$('run-query').disabled=false;$('submit-query').textContent='Submit answer →';
    $('submit-error').textContent=`Submission could not be saved: ${error.message}. Please try again.`;$('submit-error').classList.remove('hidden');
  }
}
function showSolution(response,dontKnow){
  $('submission-heading').textContent=dontKnow?'That’s okay. Let’s learn from the solution.':'Answer submitted!';
  $('submission-subheading').textContent=API_URL?'Your response has been saved.':'Preview only: submissions are not enabled.';
  $('solution-title').textContent=currentQuestion.title;
  $('solution-intro').textContent='Here is the official solution and a breakdown of how it works.';
  $('solution-code').textContent=response.solution_sql||currentQuestion.solution_sql||'Solution has not been added yet.';
  $('solution-explanation').innerHTML=formatText(response.solution_explanation||currentQuestion.solution_explanation||'No explanation has been added yet.');
  $('summary-name').textContent=student.name;$('summary-email').textContent=student.email;$('summary-question').textContent=currentQuestion.question_id;$('summary-status').textContent=dontKnow?'I don’t know':'Submitted';
  $('next-question').textContent=questionIndex<questions.length-1?'Next question →':'Back to questions →';
  $('progress-percent').textContent='100%';$('progress-bar').style.width='100%';
  showScreen('solution-screen');
}

$('registration-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const submitButton=form.querySelector('button[type="submit"]');
  if(submitButton.disabled) return;
  const name=$('student-name').value.trim(),email=$('student-email').value.trim().toLowerCase();
  if(!name||!email||!/^\S+@\S+\.\S+$/.test(email)){toast('Enter a valid name and email address.');return;}
  student={name,email};$('student-chip-name').textContent=name;$('student-initials').textContent=name.split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase();$('student-chip').classList.remove('hidden');
  $('footer-student').textContent=name;
  submitButton.disabled=true;
  submitButton.textContent='Setting up your practice...';
  form.setAttribute('aria-busy','true');
  try{
    const [registration,loaded]=await Promise.all([apiRegisterStudent(name,email),getQuestionCatalog()]);
    sections=loaded.sections||[];
    allQuestions=(loaded.questions||[]).filter(q=>q.active===true||String(q.active).toLowerCase()==='true'||q.active===undefined);
    allQuestions=allQuestions.map(q=>({...q,section_id:String(q.section_id||'general'),section_name:String(q.section_name||'General')}));
    renderSectionChooser();
  }catch(error){toast(error.message);setConnection(false,'Connection issue');}
  finally{
    submitButton.disabled=false;
    submitButton.innerHTML='Start practising <span>→</span>';
    form.removeAttribute('aria-busy');
  }
});
$('simplify-button').addEventListener('click',()=>{const box=$('simplified-box');box.classList.toggle('hidden');$('simplify-button').innerHTML=box.classList.contains('hidden')?'<span class="bulb-icon">✧</span> Simplify question <span class="button-chevron">⌄</span>':'<span class="bulb-icon">✧</span> Hide explanation <span class="button-chevron">⌃</span>';});
$('run-query').addEventListener('click',runQuery);
$('submit-query').addEventListener('click',submitAnswer);
$('clear-query').addEventListener('click',()=>{resetEditor();toast('Editor cleared.');});
$('dont-know').addEventListener('change',event=>{const checked=event.target.checked;$('run-query').disabled=checked;$('clear-query').disabled=checked;if(checked){setQuery('');lastExecution=null;$('execution-panel').classList.add('hidden');}else if(!getQuery().trim()){setQuery('-- Write your SQL query here\n');}});
$('next-question').addEventListener('click',()=>{if(questionIndex<questions.length-1){questionIndex++;renderQuestion();showScreen('practice-screen');}else{returnToQuestionList();}});
$('questions-back-to-chapters').addEventListener('click',returnToSections);
$('back-to-question-list').addEventListener('click',returnToQuestionList);
$('copy-solution').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('solution-code').textContent);toast('Solution copied.');}catch{toast('Could not access clipboard in this browser.');}});
document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter'&&!$('practice-screen').classList.contains('hidden')){event.preventDefault();runQuery();}});

(async()=>{
  if(ADMIN_PREVIEW){
    student={name:'Preview mode',email:''};
    sections=[{section_id:ADMIN_PREVIEW.section_id||'general',section_name:ADMIN_PREVIEW.section_name||'General',active:true,sort_order:1}];
    currentSection=sections[0];
    questions=[ADMIN_PREVIEW];
    allQuestions=questions.slice();
    questionIndex=0;
    setConnection(false,'Admin preview');
    const banner=document.createElement('div');
    banner.textContent='ADMIN PREVIEW · This is how the question appears to students. SQL execution is available, but submissions are disabled. Close this tab to return to the Admin Dashboard.';
    banner.style.cssText='margin:14px auto 0;max-width:1332px;padding:12px 16px;border:1px solid #806a3c;border-radius:9px;background:#352b19;color:#f3d99d;font:600 13px/1.5 system-ui,sans-serif;';
    const topbar=document.querySelector('.topbar');
    if(topbar) topbar.insertAdjacentElement('afterend',banner);
    renderQuestion();
    showScreen('practice-screen');
    await initEditor();
    $('submit-query').disabled=true;
    $('submit-query').textContent='Preview only';
    $('submit-query').title='Submissions are disabled in admin preview mode.';
    $('dont-know').disabled=true;
    $('dont-know').title='Submissions are disabled in admin preview mode.';
    return;
  }
  if(API_URL){setConnection(false,'Checking service');try{await getQuestionCatalog();setConnection(true,'Ready to practise');}catch(error){setConnection(false,'Service unavailable');console.error(error);}}
  else{setConnection(false,'Demo mode');}
})();
