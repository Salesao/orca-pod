"""Fresh workspaces and isolated workers. Index 10+ are confirmed runs. Keep pilots separately."""
import pathlib
import subprocess
import sys
import time
import json

root=pathlib.Path(__file__).parent
schedule={
    'quality':[(name,'test',10) for name in ['new-basic','new-local','new-always','v15-basic','v15-local','R','Q0','Q1']],
    'closed':[(name,'closed',10) for name in ['new-basic','new-local','v15-basic','R','Q0','Q1','v15-local']],
    'mixed':[(n,'mixed',10+i) for i in range(5) for n in
             ['v15-basic','new-basic','v15-local','new-local','R','Q0','Q1'][::1 if i%2==0 else -1]],
    'cli':[(n,'cli',10) for n in ['new-basic','new-local']]
}
for item in sys.argv[1:]:
    for engine,split,i in schedule[item]:
        print(json.dumps(dict(engine=engine,split=split,run=i,start=time.time())),flush=True)
        status=subprocess.run([sys.executable,root/'measure.py',engine,split,str(i)])
        print(json.dumps(dict(engine=engine,split=split,run=i,status=status.returncode,end=time.time())),flush=True)
