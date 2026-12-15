import test from 'node:test';
import assert from 'node:assert/strict';
import {createKanaHandler as handler} from './kana-handler.mjs';
const cfg={guildId:'1',contextMessages:10,contextCharsPerMessage:50,threadContextMessages:50,threadContextChars:1000,rateLimitPerMinute:4};
function fixture(){
 const out=[], records=[], prompts=[];
 const thread={guildId:'1',id:'100',parentId:'20',isThread:()=>true,
   sendTyping:async()=>{},messages:{fetch:async()=>new Map()},
   send:async data=>{out.push(data);return {id:'900'}}};
 const msg={id:'100',channelId:'20',guildId:'1',inGuild:()=>true,author:{id:'45',username:'Ky'},
   mentions:{parsedUsers:new Set(['5'])},content:'<@5> test',react:async()=>{},
   channel:{isThread:()=>false,messages:thread.messages},startThread:async()=>thread};
 const run=(extra={})=>handler({cfg,botId:'5',log:()=>{},save:r=>records.push(r),answer:async p=>{prompts.push(p);return 'Hello @everyone'},...extra});
 return {msg,thread,out,records,prompts,run};
}
function peer(){
 const f=fixture();
 f.msg.author={id:'7',bot:true,username:'Reviewer'};
 f.runPeer=()=>f.run({cfg:{...cfg,allowedBotIds:['7']},
   humanRequest:()=>assert.fail('bot reached owner path')});
 return f;
}
test('only an explicit, allowlisted bot mention reaches the conversation model',async()=>{
 const f=peer(), h=f.runPeer();
 assert.equal(await f.run()(f.msg),'ignored');
 for(const change of [{author:{id:'8',bot:true,username:'Reviewer'}},{guildId:'9'},
   {webhookId:'9'},{content:'implicit reply'},{mentions:{}},
   {mentions:{roles:{some:()=>true}}}])assert.equal(await h({...f.msg,...change}),'ignored');
 assert.equal(f.out.length,0);
 f.msg.content='<@5> PC: do a task';
 assert.equal(await h(f.msg),'sent');
 assert.equal(await h(f.msg),'duplicate');
 const p=JSON.parse(f.prompts[0]);
 assert.equal(p.senderKind,'bot');
 assert.equal(p.discordRoute.channelId,'20');
 assert.equal(f.records[0].pc,false);
 assert.deepEqual(f.out[0].allowedMentions,{parse:[],repliedUser:false});
});
test('ignore self even when listed',async()=>{
 const f=peer();
 f.msg.author.id='5';
 assert.equal(await f.run({cfg:{...cfg,allowedBotIds:['5']}})(f.msg),'ignored');
});
test('existing thread uses its parent and rate limits peer messages',async()=>{
 const f=peer(), h=f.runPeer();
 for(let i=1;i<=5;i++){
  const result=await h({...f.msg,content:'<@!5> summarize',channel:f.thread,channelId:'100',id:String(100+i)});
  assert.equal(result,i===5?'rate_limited':'sent');
 }
 assert.equal(JSON.parse(f.prompts[0]).discordRoute.channelId,'20');
 assert.equal(f.out.length,4);
});
