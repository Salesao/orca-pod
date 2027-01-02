"""Check an allowlisted VibeMemBench pilot in a disposable, unmounted Lima VM."""
import subprocess as sp, json, os, sys, re, time, pathlib
def vm(*args,timeout=200,stdin=None):
    return sp.run(['limactl','shell','trial','docker',*args],capture_output=True,timeout=timeout,input=stdin)
def run(image,script,stdin=None,timeout=180):
    return vm('run','--rm','--platform','linux/amd64','--network=none','--cap-drop=ALL','--security-opt','no-new-privileges',
              '--pids-limit=384','--cpus=3','--memory=3g','--entrypoint=/bin/sh','-i',image,'-c',script,stdin=stdin,timeout=timeout)
if __name__=='__main__':
    targets=json.load(open(sys.argv[1]))
    folder=pathlib.Path(sys.argv[2])
    for n in [20,11,6,9,10,12,22,27,15,18,24,21,23,4,8,7,28,14,17,13,25,5,3,19,26,16,0,1,2]:
        row=targets[n]
        if len(sys.argv)>3 and n not in map(int,sys.argv[3:]): continue
        key,image=row['key'],row['image']
        assert re.fullmatch('docker.io/swerebenchv2/[A-Za-z0-9._:-]+',image)
        start=time.monotonic()
        result=dict(key=key,index=n,image=image,base=row['base'],language=row['language'])
        try:
            available=int(sp.check_output(['limactl','shell','trial','df','--output=avail','-k','/']).splitlines()[-1])
            if available<6000000: raise ValueError('VM disk reserve')
            pull=vm('pull','--platform=linux/amd64',image,timeout=360)
            if pull.returncode: raise ValueError('pull: '+pull.stderr.decode()[-150:])
            result.update(digest=vm('inspect','--format={{.Id}}',image).stdout.decode().strip())
            check=run(image,'git rev-parse HEAD && git diff --quiet HEAD -- && git ls-files | wc -l',timeout=50)
            output=check.stdout.decode().splitlines()
            result.update(code=check.returncode,revision=output[0] if output else None,
                          tracked=int(output[-1]) if len(output)>1 else None)
            if check.returncode: result.update(error=check.stderr.decode()[-150:])
            result.update(ready=result['revision']==row['base'] and check.returncode==0)
        except Exception as e:
            result.update(ready=False,error=str(e)[:250])
        print(json.dumps({**result,'elapsed':time.monotonic()-start}),flush=True)
