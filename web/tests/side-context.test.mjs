import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBrief } from '../src/places/brief/views.js';
import { contextButtons } from '../src/places/ask/context.js';

test('edition actions use only visible, current sources and escape suggested labels', () => {
  const source = { id:'msg',kind:'mail',author:'Ada Vale',title:'Meeting tomorrow',mail:{box:'inbox',account:'home',replies:[{label:'Yes <script>',text:'Yes'}]} };
  const edition = {state:'ready', paragraphs:[{section:'mail',text:'Ada Vale asks about 08:30.',ids:['msg'],suggestion:{action:'reply',id:'msg'}}]};
  const state = {items:[source],statusFilter:'active',server:{brief:{edition},mail:{list:[{ai:'agent',source:'home'}]}}};
  const html = renderBrief(state);
  // The name of a source is the link to it, not bold text.
  assert.match(html,/<p><button type="button" class="brief-citation"[^>]*data-id="msg"[^>]*>(?:<svg.*?<\/svg>)? ?Ada Vale<\/button> asks about <strong>08:30<\/strong>\.<\/p>/);
  assert.match(html,/data-action="brief-edition-reply"\s+data-id="msg">.*Draft a reply<\/button><span>to Ada Vale<\/span>/);
  assert.match(contextButtons(state,source),/Draft · Yes &lt;script&gt;/);
  state.server.mail.list[0].ai = 'none';
  assert.doesNotMatch(renderBrief(state),/brief-edition-reply/);
  state.server.mail.list[0].ai = 'agent';
  edition.stale = true;
  assert.doesNotMatch(renderBrief(state),/brief-edition-reply/);
  source.private = true;
  assert.doesNotMatch(renderBrief(state),/Ada Vale/);
});
test('media actions depend on Ask availability, privacy, save and read-only state', () => {
  const item = {kind:'podcast',title:'Radio',id:'radio'};
  const state = {server:{ask:{},ai:{state:'ready'}}};
  assert.match(contextButtons(state,item),/Tell me more.*Listen later/);
  assert.equal(contextButtons(state,{...item,private:true}),'');
  assert.equal(contextButtons({...state,isReadOnly:true},item),'');
  assert.equal(contextButtons({server:{}},{...item,saved:true}),'');
});

test('consent changes and existing edits block automatic insertion of a cached suggestion', async () => {
  const { askActions } = await import('../src/places/ask/actions.js');
  for (const scenario of ['fresh','edited','revoked','revised']) {
    const source = { id:'m', mail:{box:'inbox',account:'home',replies:[{text:'Yes'}]} };
    const account = {source:'home',ai:'agent'};
    const state = { items:[source], server:{mail:{list:[account]}}, mail:{details:{},drafts:{}}, ask:{} };
    const inserted = [];
    const store = {
      getState:() => state,
      setAskContext:context => {state.ask.context = context;},
      openPanel:tab => assert.equal(tab,'ask'),
      async answerMail() {
        state.mail.details.m = {answer:'d'};
        state.mail.drafts.d = {fields:{text:scenario === 'edited' ? 'Already written' : ''}};
        if (scenario === 'revoked') account.ai = 'none';
        if (scenario === 'revised') source.mail.replies[0].text = 'No';
      },
      suggestInDraft:(id,n) => inserted.push([id,n]),
    };
    await askActions['context-open']({store,event:{isTrusted:true},el:{dataset:{kind:'suggest'}},id:'m'});
    assert.deepEqual(inserted,scenario === 'fresh' ? [['m',0]] : []);
  }
});

test('Brief targets the second source and reviews a notes request without writing or sending', async () => {
  const { askActions } = await import('../src/places/ask/actions.js');
  const items = ['one','two'].map(id => ({id,kind:'reading',author:id,title:'Story '+id}));
  const row = {section:'news',text:'The ferry will run later.',ids:['one','two'],suggestion:{action:'notes',id:'two'}};
  const knowledge = {folder:'test',isAvailable:true,isObsidian:true};
  const state = {items,statusFilter:'active',server:{ask:{},ai:{state:'ready'},knowledge,brief:{edition:{paragraphs:[row]}}}};
  const html = renderBrief(state);
  assert.match(html,/data-id="two" data-kind="notes".*Summarise for Obsidian/);
  assert.doesNotMatch(html,/data-kind="ask"/);
  const opened = [];
  const click = () => askActions['context-open']({id:'two',event:{isTrusted:true},el:{dataset:{kind:'notes'}},store:{getState:()=>state,openAsk:(...args)=>opened.push(args)}});
  await click();
  assert.equal(opened[0][0],'two');
  assert.match(opened[0][1].draft,/save_to_notes_folder/);
  assert.equal(opened[0][1].prompt,undefined);
  knowledge.isAvailable = false;
  await click();
  assert.equal(opened.length,1);
  assert.doesNotMatch(renderBrief(state),/context-open/);
  knowledge.isAvailable = true;
  row.suggestion = null;
  assert.doesNotMatch(renderBrief(state),/context-open/);
});
