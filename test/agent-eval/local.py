"""Loopback-only experimental model for synthetic agent trials. No tools execute here."""
import http.server, json, os, re, sys, time, uuid
from mlx_lm import load, generate
from mlx_lm.sample_utils import make_sampler

model,tokenizer=load(sys.argv[1])
name='qwen-coder-local'
class Endpoint(http.server.BaseHTTPRequestHandler):
    def answer(self,obj,status=200):
        b=json.dumps(obj).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def do_GET(self):
        self.answer({'object':'list','data':[{'id':name,'object':'model','owned_by':'local'}]})
    def do_POST(self):
        if self.path!='/v1/chat/completions' or self.headers.get('Authorization')!='Bearer local-benchmark':
            return self.answer({},403)
        n=int(self.headers.get('Content-Length',0))
        if not 0<n<180000: return self.answer({},413)
        try:
            q=json.loads(self.rfile.read(n))
            if q.get('stream'): raise ValueError('Nonstreaming requests only')
            t=time.perf_counter()
            prompt=tokenizer.apply_chat_template(q['messages'],tools=q.get('tools'),tokenize=False,add_generation_prompt=True)
            count=len(tokenizer.encode(prompt))
            if count>24000: raise ValueError('Context too large')
            text=generate(model,tokenizer,prompt=prompt,max_tokens=min(1024,q.get('max_tokens') or 384),sampler=make_sampler(temp=0))
            out=len(tokenizer.encode(text))
            calls=[]
            for raw in re.findall(r'<tool_call>(.*?)</tool_call>',text,re.S):
                try:
                    tool=json.loads(raw)
                    calls.append({'id':'call_'+uuid.uuid4().hex,'type':'function','function':{'name':tool['name'],'arguments':json.dumps(tool['arguments'])}})
                except Exception: pass
            msg={'role':'assistant','content':text if not calls else None}
            if calls: msg['tool_calls']=calls
            usage={'prompt_tokens':count,'completion_tokens':out,'total_tokens':count+out}
            print(json.dumps({**usage,'tools':len(calls),'ms':(time.perf_counter()-t)*1000}),flush=True)
            self.answer({'id':'chatcmpl-'+uuid.uuid4().hex,'model':name,'object':'chat.completion','created':int(time.time()),'choices':[{'index':0,'message':msg,'finish_reason':'tool_calls' if calls else 'stop'}],'usage':usage})
        except Exception as exc:
            print(type(exc).__name__,flush=True)
            self.answer({'error':{'message':str(exc)}},400)
server=http.server.HTTPServer(('127.0.0.1',48673),Endpoint)
print('ready',flush=True)
server.serve_forever()
