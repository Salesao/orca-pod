import {randomUUID} from 'node:crypto';
import {profiles} from './search-profiles.mjs';

const canonical=s=>s.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export const aliasKey=s=>canonical(s).replaceAll(' ','');
const factors={ms:1,s:1000,min:60000,h:3600000};
export function candidates(db,q) {
  if(typeof q.name!=='string' || (q.scope!==undefined && (typeof q.scope!=='string'||!q.scope.trim())))
    throw Error('Invalid attribute name or scope');
  const name=aliasKey(q.name);
  if(!name) throw Error('Missing attribute name');
  const words=new Set(canonical(q.name+' '+(q.definition||'')).split(' '));
  return db.prepare('SELECT * FROM attributes WHERE scope=?').all(q.scope||'project').map(a=>{
    const alias=db.prepare('SELECT name FROM aliases WHERE attribute_id=?').all(a.id).some(r=>r.name===name);
    const other=new Set(canonical(a.name+' '+a.definition).split(' '));
    const overlap=[...other].filter(w=>words.has(w)).length;
    const barriers=['dimension','type','definition'].filter(k=>q[k] && canonical(q[k])!==canonical(a[k]));
    const similarity=alias?100:Math.round(100*2*overlap/(words.size+other.size));
    return {...a,similarity,features:{alias,overlap},barriers};
  }).sort((a,b)=>b.similarity-a.similarity||Number(b.features.alias)-Number(a.features.alias)||a.id.localeCompare(b.id)).slice(0,8);
}
export function register(db,q,event) {
  if(typeof q.definition!=='string'||!q.definition.trim()) throw Error('Attribute definition required');
  const list=candidates(db,q), exact=list.find(a=>a.features.alias);
  const id=q.attributeId||exact?.id||randomUUID();
  const prior=db.prepare('SELECT * FROM attributes WHERE id=?').get(id);
  const scope=q.scope||'project', dimension=q.dimension??prior?.dimension??'scalar',type=q.type??prior?.type??'number';
  if(!['number','string','boolean'].includes(type)||typeof dimension!=='string'||!dimension.trim())
    throw Error('Invalid attribute type or dimension');
  for(const list of [q.units,q.aliases]) if(list!==undefined && (!Array.isArray(list) ||
      list.some(value=>typeof value!=='string'||!value.trim()))) throw Error('Invalid units or aliases');
  if(q.units && new Set(q.units).size!==q.units.length) throw Error('Duplicate unit');
  const units=q.units??(prior?JSON.parse(prior.units):[]);
  if(dimension==='time' && (type!=='number' || !units.length || units.some(u=>!Object.hasOwn(factors,u))))
    throw Error('Incompatible time unit');
  if(dimension!=='time' && units.length>1) throw Error('Unknown conversion between units');
  if(q.attributeId && !prior) throw Error('Unknown attribute');
  if(prior && (scope!==prior.scope || dimension!==prior.dimension || type!==prior.type ||
    q.units && JSON.stringify([...q.units].sort())!==JSON.stringify(JSON.parse(prior.units).sort()) ||
    canonical(q.definition)!==canonical(prior.definition))) throw Error('Incompatible meaning; keep separate');
  if(!prior) db.prepare('INSERT INTO attributes VALUES(?,?,?,?,?,?,?)').run(id,q.name,q.definition,scope,dimension,type,JSON.stringify(q.units||[]));
  else if(q.rename) db.prepare('UPDATE attributes SET name=? WHERE id=?').run(q.name,id);
  for(const name of [q.name,...q.aliases||[]]) {
    const key=aliasKey(name);
    if(!key) throw Error('Invalid alias');
    db.prepare('INSERT OR IGNORE INTO aliases VALUES(?,?,?)').run(key,scope,id);
    if(db.prepare('SELECT attribute_id FROM aliases WHERE name=? AND scope=?').get(key,scope).attribute_id!==id) throw Error('Alias conflict');
  }
  db.prepare('INSERT INTO attribute_history VALUES(?,?,?,?)').run(randomUUID(),id,event,JSON.stringify({name:q.name,aliases:q.aliases,prior:prior?.name}));
  return {id,candidates:list,possibleDuplicate:!prior && list.some(a=>a.similarity>=60)};
}
export function normalize(db,attrs={}) {
  if(!attrs||typeof attrs!=='object'||Array.isArray(attrs)) throw Error('Invalid attributes');
  const out={};
  for(const [name,item] of Object.entries(attrs)) {
    const scope=item?.scope??'project';
    const a=db.prepare('SELECT * FROM attributes WHERE scope=? AND (id=? OR id=(SELECT attribute_id FROM aliases WHERE name=? AND scope=?))')
      .get(scope,name,aliasKey(name),scope);
    if(!a || out[a.id]) throw Error('Unknown or repeated attribute');
    const value=item?.value??item, unit=item?.unit??null;
    const units=JSON.parse(a.units);
    if(typeof value!==a.type || !['number','string','boolean'].includes(a.type) || a.type==='number'&&!Number.isFinite(value)
        || (units.length && !units.includes(unit)) || (!units.length && unit!==null)) throw Error('Incompatible type or missing unit');
    const normalized=a.dimension==='time' && Object.hasOwn(factors,unit)?value*factors[unit]:value;
    if(typeof normalized==='number' && !Number.isFinite(normalized)) throw Error('Unit overflow');
    out[a.id]={name:a.name,value,unit,normalized,...(scope==='project'?{}:{scope})};
  }
  return out;
}

// Changes to a registry entry can reindex facts that predate a review.
// Project only the changed names and postings for the synchronous lookup.
// Roll back before yielding to the encoder or charging the packet. Never
// reconstruct erased names from text, even when an older event lists them.
export function atRegistryCut(db,ctx,lookup,reindex) {
  const cut=ctx.snapshot;
  if(cut==null) return lookup();
  const limit=profiles(ctx.profiles).customResources.scan;
  const changed=db.prepare('SELECT DISTINCT attribute_id FROM attribute_history WHERE event>? LIMIT ?').all(cut,limit+1);
  if(!changed.length) return lookup();
  if(changed.length>limit) throw Error('Review registry exceeds scan limit');
  const facts=new Set();
  db.exec('SAVEPOINT registry_cut');
  try {
    const history=db.prepare('SELECT event,details FROM attribute_history WHERE attribute_id=? ORDER BY event,rowid');
    const names=db.prepare('SELECT name FROM aliases WHERE attribute_id=?');
    const remove=db.prepare('DELETE FROM aliases WHERE attribute_id=? AND name=?');
    const versions=db.prepare('SELECT DISTINCT f.version_id FROM facts f JOIN versions v ON v.id=f.version_id WHERE f.attribute_id=? AND v.event<=? LIMIT ?');
    for(const {attribute_id:id} of changed) {
      const known=new Set();
      let previous;
      for(const row of history.iterate(id)) {
        const {name,aliases=[],prior}=JSON.parse(row.details);
        if(row.event>cut) { previous=prior; break; }
        for(const label of [name,...aliases]) known.add(aliasKey(label));
      }
      for(const row of names.all(id)) if(!known.has(row.name)) remove.run(id,row.name);
      if(!known.size) db.prepare('UPDATE attributes SET scope=NULL WHERE id=?').run(id);
      else if(previous) db.prepare('UPDATE attributes SET name=? WHERE id=?').run(previous,id);
      if(reindex) for(const row of versions.iterate(id,cut,limit+1)) {
        facts.add(row.version_id);
        if(facts.size>limit) throw Error('Review postings exceed scan limit');
      }
    }
    const version=db.prepare('SELECT * FROM versions WHERE id=?');
    for(const id of facts) reindex(db,version.get(id));
    return lookup();
  } finally { db.exec('ROLLBACK TO registry_cut; RELEASE registry_cut'); }
}
