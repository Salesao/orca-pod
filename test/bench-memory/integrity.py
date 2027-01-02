"""Run the upstream evaluator with fresh, private service profiles for each probe."""
from dataclasses import asdict
from pathlib import Path
import tempfile
import hashlib
import tarfile
import json
import subprocess
import sys
import os

here=Path(__file__).parent.resolve()
lab=Path.cwd()
archive=lab/'datasets/memory-integrity-lab.tgz'
if hashlib.sha256(archive.read_bytes()).hexdigest()!='669d946cb667da385022a58fad7959e5dbcac1266e7e1e01c635b36d54ed92b1':
    raise ValueError('Memory Integrity Lab archive changed')
source=tempfile.TemporaryDirectory(dir=lab/'tmp')
with tarfile.open(archive) as package:
    package.extractall(source.name,filter='data')
sys.path.insert(0,str(Path(source.name)/'memory-integrity-lab-main'))
from memory_integrity_lab.models import Memory
from memory_integrity_lab.evaluate import evaluate
from memory_integrity_lab.scenarios import synthetic_suite

class Adapter:
    def __init__(self):
        self.home=tempfile.TemporaryDirectory(dir=lab/'tmp')
        path=self.home.name
        self.proc=subprocess.Popen(['node',here/'integrity.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,
                                  cwd=path,env=dict(PATH=os.environ['PATH'],HOME=path,TMPDIR=path,LANG='en_US.UTF-8'))
    def send(self,op,data):
        print(json.dumps({op:asdict(data)}),file=self.proc.stdin,flush=True)
        return json.loads(self.proc.stdout.readline())
    def ingest(self,event):
        self.send('ingest',event)
    def retrieve(self,query):
        return [Memory(**v) for v in self.send('query',query)['rows']]
    def close(self):
        self.proc.stdin.close()
        status=self.proc.wait()
        self.home.cleanup()
        assert status==0

report=evaluate(synthetic_suite(),Adapter,'Orca Memory Service').to_dict()
for row in report['outcomes']:
    for field in ['actual','expected','query']:
        del row[field]
print(json.dumps(report,indent=2))
sys.exit(0 if report['passed'] else 1)
