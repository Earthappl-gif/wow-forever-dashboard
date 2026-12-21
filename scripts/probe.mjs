const tr=await fetch('https://oauth.battle.net/token',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(process.env.BLIZZARD_CLIENT_ID+':'+process.env.BLIZZARD_CLIENT_SECRET).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials'});
const t=(await tr.json()).access_token;
const get=async p=>{const r=await fetch('https://eu.api.blizzard.com'+p+'?namespace=profile-forever-eu&locale=en_GB',{headers:{Authorization:'Bearer '+t}});return {s:r.status,j:r.ok?await r.json():null}};
const C='/profile/wow/character/ter-apel';
const st=await get(C+'/achievements/statistics');
console.log('STATS',st.s);
for(const c of st.j?.categories||[]){console.log('CAT',c.id,c.name);for(const x of c.statistics||[])console.log('  ',x.id,x.name,x.quantity,x.last_updated_timestamp,x.description||'');for(const sc of c.sub_categories||[]){console.log(' SUB',sc.id,sc.name);for(const x of sc.statistics||[])console.log('    ',x.id,x.name,x.quantity,x.last_updated_timestamp,x.description||'')}}
const q=await get(C+'/quests'),d=await get(C+'/quests/completed');
console.log('QUESTS',q.s,JSON.stringify(q.j).slice(0,3000));
console.log('DONE',d.s,d.j?.quests?.length,JSON.stringify(d.j?.quests?.slice(0,3)));
console.log('CHAIN',JSON.stringify([...(d.j?.quests||[]),...(q.j?.in_progress||[]).map(x=>({...x,ip:1}))].filter(x=>/Earnest|Supernatural Dev|Distiller|Ectoplasm|Portable Power|Shifty|Deliana|Just Comp|Anthion|Dead Man|Proof of Life|Falrin|Instigator|The Challenge|Bodley|Three Kings|Components|Valthalak|Alcaz|Final Prep|Back to the Beg|Saving the Best/i.test(x.name)).map(x=>[x.id,x.name,x.ip])));
const dg=await get(C+'/encounters/dungeons');
console.log('DUNG',dg.s,JSON.stringify(dg.j).slice(0,1500));
const ro=await get('/data/wow/guild/sociale-werkplaats/roster');
console.log('ROSTER',JSON.stringify(ro.j.members.slice(0,2)));
