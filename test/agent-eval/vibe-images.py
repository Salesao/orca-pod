"""Anonymous metadata probes only; the manifest contains no private inputs."""
import json,urllib.request,urllib.error,sys,concurrent.futures
items=json.load(open(sys.argv[1]))
def get(url,headers={}):
    return json.load(urllib.request.urlopen(urllib.request.Request(url,headers=headers),timeout=15))
def check(item):
    image=item['image']
    repo,tag=image.removeprefix('docker.io/').split(':')
    out=dict(key=item['key'],image=image)
    try:
        token=get('https://auth.docker.io/token?service=registry.docker.io&scope=repository:'+repo+':pull')['token']
        base='https://registry-1.docker.io/v2/'+repo
        headers={'Authorization':'Bearer '+token,'Accept':'application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json'}
        m=get(base+'/manifests/'+tag,headers)
        if 'manifests' in m: out['platforms']=[v.get('platform',{}) for v in m['manifests']]
        else:
            out['size']=sum(v.get('size',0) for v in m['layers'])
            out['platforms']=[get(base+'/blobs/'+m['config']['digest'],headers).get('architecture')]
    except Exception as e: out['error']=str(e)[:110]
    return out
with concurrent.futures.ThreadPoolExecutor(4) as pool:
    for row in pool.map(check,items): print(json.dumps(row),flush=True)
