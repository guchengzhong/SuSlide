from browser_session import editor_context
from pathlib import Path
import json,subprocess,urllib.request,uuid,statistics
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parent.parent;env=dict(l.split('=',1) for l in (root/'.env').read_text().splitlines() if '=' in l)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def api(path,body=None):return json.loads(opener.open(urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'})).read())
workspace=api('/api/workspaces',{'name':'内部性能验收 '+uuid.uuid4().hex[:6]})
d=api('/api/decks',{'title':'缩略图性能固定材料','workspaceId':workspace['id']})
js=r'''
import {applyBatch,dependenciesFor,makeElement} from '@suslide/document';
const d=JSON.parse(process.argv[1]),ops=[];
for(let i=0;i<30;i++){const elements=Array.from({length:12},(_,j)=>makeElement({id:`bench_${i}_${j}`,type:'text',text:`第 ${i+1} 页 文字 ${j} 可编辑演示内容`,name:`性能对象 ${j}`,geometry:{x:80+j%3*380,y:50+Math.floor(j/3)*150,width:340,height:110,rotation:0}}));if(i===0)ops.push(...elements.map(element=>({type:'addElement',slideId:d.slides[0].id,element})));else ops.push({type:'addSlide',slideId:`bench_slide_${i}`,name:`基准 ${i+1}`,elements});}
console.log(JSON.stringify({idempotencyKey:'benchmark_seed',readSet:dependenciesFor(d,ops),ops}));
'''
r=subprocess.run(['node','--import','tsx','--input-type=module','--eval',js,json.dumps(d)],cwd=root,capture_output=True,text=True,check=True)
api('/api/decks/'+d['id']+'/operations',json.loads(r.stdout))
results={}
with sync_playwright() as pw:
 exe=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))[-1]
 b=pw.chromium.launch(executable_path=str(exe),args=['--no-sandbox'])
 for label,port in [('before',5174),('after',5173)]:
  c=editor_context(b,viewport={'width':1440,'height':1000})
  c.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(d['id'])+');localStorage.setItem("mappt.workspace.local-editor",'+json.dumps(workspace['id'])+');')
  c.add_init_script('window.drawCounts=0;const clear=CanvasRenderingContext2D.prototype.clearRect;CanvasRenderingContext2D.prototype.clearRect=function(...args){const p=this.canvas.closest(".thumbnail-paper");if(p)window.drawCounts++;return clear.apply(this,args)}')
  p=c.new_page();p.goto('http://localhost:'+str(port),wait_until='networkidle');expect(p.locator('.slide-thumbnail')).to_have_count(30)
  times=[];draws=[]
  for i in range(24):
   result=p.evaluate('''i=>new Promise(resolve=>{window.drawCounts=0;const start=performance.now();document.querySelectorAll('.layer-row button[aria-label]');const button=[...document.querySelectorAll('.layer-row')].find(b=>b.textContent==='性能对象 '+(i%2));button.click();requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({ms:performance.now()-start,draws:window.drawCounts})));})''',i)
   if i>3:times.append(result['ms']);draws.append(result['draws'])
  results[label]={'medianMs':round(statistics.median(times),2),'medianThumbnailClears':statistics.median(draws),'samples':20};c.close()
 b.close()
(root/'.local/ui-performance.json').write_text(json.dumps(results,indent=2));print(json.dumps(results))
