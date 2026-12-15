import {buildPayload,isMentioned,makeRateLimiter,resolveReplyThread} from './bridge-core.mjs';
export function split(text){
 const out=[];let part='';
 for(const c of text){if(part.length+c.length>1950){out.push(part);part=''}part+=c}
 if(part)out.push(part);
 return out;
}
const row=m=>({name:String(m.author?.name??m.author??'unknown').slice(0,80),text:m.content||'',
 files:(m.attachment_details||m.attachments||[]).map(a=>a.name||'attachment')});
export function makePrompt(p,shared={}){
 return JSON.stringify({...shared,discordRoute:{
   guildId:p.guild_id??null,
   channelId:(p.in_thread?p.parent_channel_id:p.channel_id)??null
 },starter:p.thread_starter_message?row(p.thread_starter_message):null,
 earlier:p.recent_context.map(row),historyLimited:!!p.context_truncated,latest:row(p)});
}

// A peer can use the conversation model only. No role mentions or implicit replies.
function accepts(m,botId,cfg){
 if(!m.inGuild?.() || m.guildId!==cfg.guildId || !m.author?.id ||
    m.author.id===botId || m.webhookId || !isMentioned(m,botId))return false;
 if(!m.author.bot)return true;
 const direct=m.mentions?.parsedUsers?.has(botId) ?? m.mentions?.users?.has(botId);
 return Array.isArray(cfg.allowedBotIds) && cfg.allowedBotIds.includes(m.author.id) &&
   direct && (m.content.includes('<@'+botId+'>') || m.content.includes('<@!'+botId+'>'));
}

export function createKanaHandler({cfg,botId,answer,log=()=>{},save=()=>{},load=()=>({}),
 proposal=()=>false,humanRequest,runHumanRequest}){
 const allow=makeRateLimiter(cfg.rateLimitPerMinute),seen=new Set(),queues=new Map();
 let pending=0;
 return async m=>{
   if(!accepts(m,botId,cfg))return 'ignored';
   if(seen.has(m.id))return 'duplicate';
   seen.add(m.id);if(seen.size>2000)seen.delete(seen.values().next().value);
   if(!allow(m.author.id)||pending>=6){await m.react('⏳').catch(()=>{});return 'rate_limited'}
   const key=m.channel.isThread()?m.channelId:m.id;
   const ids={message_id:m.id,channel_id:m.channelId,author_id:m.author.id,thread:key};
   pending++;
   const run=async()=>{
     let timer,step='thread';
     const receipts=[];
     try{
       const t=await resolveReplyThread(m);
       if(!t?.isThread()||t.guildId!==cfg.guildId||t.id!==key||(!m.channel.isThread()&&t.parentId!==m.channelId))throw Error('wrong target');
       log({event:'ask',...ids});
       await m.react(cfg.reactionEmoji).catch(()=>{});
       const tick=()=>t.sendTyping().catch(()=>{});
       tick();timer=setInterval(tick,8000);
       step='context';
       const payload=await buildPayload(m,botId,{...cfg,threadContextMessages:Math.min(100,cfg.threadContextMessages),threadContextChars:Math.min(48000,cfg.threadContextChars)});
       step='model';
       const shared=load(key);
       const request=!m.author.bot && humanRequest?.(m);
       let reply;
       if(request){
         step='pc';
         log({event:'pc_request',...ids});
         reply=await runHumanRequest(request,shared.team,m.id);
       }else reply=await answer(makePrompt(payload,{...shared,senderKind:m.author.bot?"bot":"human"}));
       step='send';
       for(const [i,content] of split(reply).entries()){
         const sent=await t.send({content,allowedMentions:{parse:[],repliedUser:false},flags:4,nonce:m.id+'-'+i,enforceNonce:true});
         receipts.push(sent.id);
       }
       step='record';
       save({at:new Date().toISOString(),...ids,revision:shared.team?.revision,pc:!!request,proposal:!m.author.bot&&!request&&proposal(payload.content),question:row(payload),reply,receipts});
       log({event:'reply_sent',...ids,receipts,context:payload.context_message_count});
       return 'sent';
     }catch{
       log({event:'failed',...ids,step,receipts});
       if(!receipts.length)await m.react(cfg.failureEmoji).catch(()=>{});
       return 'failed';
     }finally{clearInterval(timer);pending--}
   };
   const next=(queues.get(key)||Promise.resolve()).then(run,run);
   queues.set(key,next);
   try{return await next}finally{if(queues.get(key)===next)queues.delete(key)}
 };
}
