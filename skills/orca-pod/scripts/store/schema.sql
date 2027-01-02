-- Schema 1. Primary tables have explicit keys for the independent recovery log.
CREATE TABLE meta(project_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, event INTEGER NOT NULL, schema_version INTEGER NOT NULL);
CREATE TABLE settings(tree_id TEXT PRIMARY KEY, setting TEXT NOT NULL, profiles TEXT NOT NULL);
CREATE TABLE operations(id TEXT PRIMARY KEY,generation INTEGER,event INTEGER UNIQUE,hash TEXT,actor TEXT,role TEXT,session TEXT,task TEXT,result TEXT);
CREATE TABLE knowledge(id TEXT PRIMARY KEY, subject TEXT NOT NULL,kind TEXT NOT NULL,
 retention TEXT CHECK(retention IN ('PERMANENT','PERSISTENT','TEMPORARY','DISPOSABLE')), pinned INTEGER CHECK(pinned IN (0,1)), expires TEXT);
CREATE INDEX subjects ON knowledge(subject,kind);
CREATE TABLE versions(id TEXT PRIMARY KEY,knowledge_id TEXT NOT NULL REFERENCES knowledge ON DELETE CASCADE,
 previous TEXT REFERENCES versions ON DELETE SET NULL,subject TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,
 rationale TEXT NOT NULL,attributes TEXT NOT NULL,event INTEGER NOT NULL,recorded_at TEXT NOT NULL);
CREATE INDEX lineage ON versions(knowledge_id,event);
CREATE INDEX candidates ON versions(subject,kind,event);
CREATE TABLE applicability(id TEXT PRIMARY KEY,version_id TEXT REFERENCES versions ON DELETE CASCADE,
 scope TEXT NOT NULL,valid_from TEXT,valid_to TEXT,since INTEGER NOT NULL,until INTEGER,
 state TEXT CHECK(state IN ('CANDIDATE','ACTIVE','SUPERSEDED','RETRACTED','ARCHIVED')),
 flags TEXT NOT NULL,score INTEGER CHECK(score BETWEEN 0 AND 100),reason TEXT,prior TEXT,
 CHECK(valid_to IS NULL OR valid_from IS NULL OR valid_from < valid_to), CHECK(until IS NULL OR since<=until));
CREATE INDEX timeline ON applicability(version_id,until,since);
CREATE INDEX effective ON applicability(state,until,scope,valid_from,valid_to);
CREATE TABLE evidence(id TEXT PRIMARY KEY,type TEXT,source TEXT NOT NULL,origin TEXT NOT NULL,
 path TEXT,revision TEXT,fragment_id TEXT,fragment TEXT,observed_at TEXT,method TEXT,available INTEGER,tree_id TEXT,stamp TEXT);
CREATE INDEX origins ON evidence(source,revision);
CREATE INDEX paths ON evidence(tree_id,path);
CREATE TABLE support(version_id TEXT REFERENCES versions ON DELETE CASCADE,evidence_id TEXT REFERENCES evidence ON DELETE CASCADE,event INTEGER,
 PRIMARY KEY(version_id,evidence_id));
CREATE INDEX supported ON support(evidence_id);
CREATE TABLE attributes(id TEXT PRIMARY KEY,name TEXT,definition TEXT,scope TEXT,dimension TEXT,type TEXT,units TEXT);
CREATE TABLE aliases(name TEXT,scope TEXT,attribute_id TEXT REFERENCES attributes ON DELETE CASCADE,PRIMARY KEY(name,scope));
CREATE TABLE attribute_history(id TEXT PRIMARY KEY,attribute_id TEXT REFERENCES attributes ON DELETE CASCADE,event INTEGER,details TEXT);
CREATE TABLE facts(version_id TEXT REFERENCES versions ON DELETE CASCADE,attribute_id TEXT REFERENCES attributes,value ANY,unit TEXT,normalized ANY,PRIMARY KEY(version_id,attribute_id));
CREATE INDEX typed ON facts(attribute_id,normalized);
CREATE TABLE links(src TEXT REFERENCES versions ON DELETE CASCADE,dst TEXT REFERENCES versions ON DELETE CASCADE,type TEXT,scope TEXT,reason TEXT,event INTEGER,
 PRIMARY KEY(src,dst,type,scope),CHECK(src<>dst));
CREATE INDEX incoming ON links(dst,type);
CREATE TABLE disputes(id TEXT PRIMARY KEY,src TEXT REFERENCES versions ON DELETE CASCADE,dst TEXT REFERENCES versions ON DELETE CASCADE,
 scope TEXT,owner TEXT,next TEXT,event INTEGER,closed INTEGER,resolution TEXT,UNIQUE(src,dst,scope));
CREATE INDEX open_disputes ON disputes(closed,src,dst);
CREATE TABLE assessments(id TEXT PRIMARY KEY,version_id TEXT REFERENCES versions ON DELETE CASCADE,event INTEGER,old_score INTEGER,new_score INTEGER,
 rule INTEGER,reason TEXT,grounds TEXT);
CREATE TABLE tasks(id TEXT PRIMARY KEY,event INTEGER,tree_id TEXT,revision TEXT,actor TEXT,role TEXT,payload TEXT);
CREATE TABLE task_versions(task_id TEXT REFERENCES tasks ON DELETE CASCADE,version_id TEXT REFERENCES versions ON DELETE CASCADE,PRIMARY KEY(task_id,version_id));
CREATE TABLE questions(id TEXT PRIMARY KEY,version_id TEXT REFERENCES versions ON DELETE CASCADE,scope TEXT,question TEXT,asked INTEGER,reply_ref TEXT,replied INTEGER,UNIQUE(version_id,scope));
CREATE TABLE reviews(id TEXT PRIMARY KEY,tree_id TEXT,revision TEXT,snapshot INTEGER,report TEXT,graph TEXT);
CREATE TABLE wiki(knowledge_id TEXT PRIMARY KEY REFERENCES knowledge ON DELETE CASCADE,version_id TEXT REFERENCES versions ON DELETE CASCADE,base TEXT,hash TEXT,pending TEXT);
CREATE TABLE maintenance(id TEXT PRIMARY KEY,profile TEXT,cursor TEXT,event INTEGER,summary TEXT);
PRAGMA user_version=1;
CREATE TABLE migration_sources(id TEXT PRIMARY KEY,tree_id TEXT,path TEXT,fragment_id TEXT,version_id TEXT REFERENCES versions ON DELETE CASCADE,metadata TEXT);
CREATE INDEX previous_version ON versions(previous);
CREATE INDEX verification_history ON assessments(version_id);
CREATE INDEX task_refs ON task_versions(version_id);
CREATE INDEX wiki_refs ON wiki(version_id);
CREATE INDEX migration_refs ON migration_sources(version_id);
CREATE INDEX attribute_events ON attribute_history(attribute_id);
CREATE INDEX alias_refs ON aliases(attribute_id);
-- Historic metadata keeps review cuts stable even after a source moves.
CREATE TABLE source_history(evidence_id TEXT REFERENCES evidence ON DELETE CASCADE,event INTEGER,path TEXT,available INTEGER,
 PRIMARY KEY(evidence_id,event));
CREATE TABLE policy_history(knowledge_id TEXT REFERENCES knowledge ON DELETE CASCADE,event INTEGER,retention TEXT,pinned INTEGER,
 PRIMARY KEY(knowledge_id,event));
CREATE TABLE review_groups(id TEXT PRIMARY KEY,review_id TEXT REFERENCES reviews ON DELETE CASCADE,code_hash TEXT);
