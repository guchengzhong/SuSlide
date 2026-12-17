"""Exercise PPTX drag/drop, preservation choices and cancellation on a disposable account."""
from pathlib import Path
import base64,json,subprocess,uuid,zipfile
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parent.parent
out=root/'.local/pptx-import-ui';out.mkdir(parents=True,exist_ok=True)
generator=r'''
import {writeFileSync} from 'node:fs';import JSZip from 'jszip';
import {applyBatch,createChart,dependenciesFor,makeElement,newDeck} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
const empty=newDeck('fixture','PPTX UI fixture','slide'),ops=[{type:'addElement',slideId:'slide',element:makeElement({id:'title',type:'text',text:'Editable import'})},{type:'addElement',slideId:'slide',element:createChart('chart','bar',()=> 'series')}];
const d=applyBatch(empty,{idempotencyKey:'seed',readSet:dependenciesFor(empty,ops),ops}).deck,z=await JSZip.loadAsync(await exportPptx(d,new Map()));
for(const name of Object.keys(z.files).filter(n=>/^ppt\/charts\/chart\d+\.xml$/.test(n)))z.file(name,(await z.file(name).async('string')).replace(/(<c:grouping\b[^>]*val=")clustered"/,'$1stacked"'));
writeFileSync('.local/pptx-import-ui/fixture.pptx',await z.generateAsync({type:'nodebuffer'}));
'''
r=subprocess.run(['node','--import','tsx','--input-type=module','--eval',generator],cwd=root,capture_output=True,text=True);assert r.returncode==0,r.stderr
checks=[];user=None

def passed(label):checks.append(label);print('PASS:',label,flush=True)
with sync_playwright() as pw:
 binaries=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
 browser=pw.chromium.launch(executable_path=str(binaries[-1]),args=['--no-sandbox']) if binaries else pw.chromium.launch()
 context=browser.new_context(viewport={'width':1280,'height':900})
 response=context.request.post('http://localhost:5173/api/auth/register',headers={'Origin':'http://localhost:5173'},data={'username':'pptxui_'+uuid.uuid4().hex[:16],'name':'文件导入交互验收','password':'Test-'+uuid.uuid4().hex});assert response.ok;user=response.json()['user']
 p=context.new_page();errors=[];downloads=[];p.on('pageerror',lambda e:errors.append(str(e)));p.on('download',lambda d:downloads.append(d))
 p.goto('http://localhost:5173',wait_until='networkidle')
 def drop(name,data):
  transfer=p.evaluate_handle('''({name,data})=>{const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],name,{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}));return transfer}''',{'name':name,'data':base64.b64encode(data).decode()})
  p.locator('.app-shell').dispatch_event('dragover',{'dataTransfer':transfer});p.locator('.app-shell').dispatch_event('drop',{'dataTransfer':transfer})
 with p.expect_response(lambda r:r.url.endswith('/api/imports/pptx') and r.request.method=='POST') as imported:drop('Fixture.pptx',(out/'fixture.pptx').read_bytes())
 result=imported.value.json();assert imported.value.status==200,result;deck=result['deck'];deck_id=deck['id']
 expect(p.get_by_role('dialog',name='导入 PPTX',exact=True)).to_have_count(0)
 expect(p.locator('.document-title input')).to_have_value('Fixture')
 assert result['placeholderObjects']==1
 passed('拖放直接创建文稿；普通账号显示明确的原生对象占位符')
 p.get_by_role('button',name='SuSlide 工作区',exact=True).click();p.get_by_role('button',name='查看 PPTX 导入说明',exact=True).click()
 report=p.get_by_role('dialog',name='PPTX 导入说明',exact=True);expect(report).to_contain_text('预览暂不可用');expect(report).to_contain_text('Arimo');p.keyboard.press('Escape');expect(report).to_have_count(0)
 passed('导入说明持续可读，说明字体替代和预览限制，Escape 可关闭')
 with p.expect_download() as downloaded:p.get_by_role('button',name='导出 PPTX',exact=True).click()
 downloaded.value.save_as(out/'unchanged.pptx');assert (out/'unchanged.pptx').read_bytes()==(out/'fixture.pptx').read_bytes()
 passed('预览不可用仍可原样导出完整原生 PPTX')
 preview=next(e for e in deck['slides'][0]['elements'] if e.get('officeFallback'))
 def resize():
  p.get_by_role('button',name=preview['name'],exact=True).click();field=p.get_by_label('对象width',exact=True);field.fill('800');field.press('Enter');expect(p.locator('.save-state')).to_contain_text('已保存')
 resize();count=len(downloads);p.get_by_role('button',name='导出 PPTX',exact=True).click()
 choice=p.get_by_role('dialog',name='导出兼容性说明',exact=True);expect(choice).to_contain_text('第 1 页');expect(choice).to_contain_text('缩放');assert len(downloads)==count
 p.get_by_role('button',name='返回文稿',exact=True).click();p.get_by_role('button',name='撤销',exact=True).click();expect(p.locator('.save-state')).to_contain_text('已保存')
 with p.expect_download() as downloaded:p.get_by_role('button',name='导出 PPTX',exact=True).click()
 downloaded.value.save_as(out/'undo.pptx');assert (out/'undo.pptx').read_bytes()==(out/'fixture.pptx').read_bytes()
 passed('不支持的编辑不会静默导出图片；取消并撤销后恢复原样导出')
 resize();count=len(downloads);p.get_by_role('button',name='导出 PPTX',exact=True).click();expect(choice).to_be_visible()
 p.get_by_role('button',name='按当前效果标准导出',exact=True).click()
 expect(choice).to_contain_text('部分对象缺少原生预览');expect(choice).to_contain_text('占位图');expect(p.get_by_role('button',name='确认导出标准 PPTX',exact=True)).to_be_visible();assert len(downloads)==count
 with p.expect_download() as downloaded:p.get_by_role('button',name='确认导出标准 PPTX',exact=True).click()
 downloaded.value.save_as(out/'standard.pptx')
 with zipfile.ZipFile(out/'standard.pptx') as z:assert not any(n.startswith('ppt/charts/chart') and n.endswith('.xml') for n in z.namelist())
 assert context.request.get('http://localhost:5173/api/decks/'+deck_id).json()['pptxSource']['id']==deck['pptxSource']['id']
 passed('明确选择标准导出才使用预览图片，源文件关联仍保留')
 before=len(context.request.get('http://localhost:5173/api/decks').json()['decks'])
 drop('Broken.pptx',b'broken package');expect(p.get_by_role('dialog',name='导入 PPTX',exact=True).get_by_role('alert')).to_be_visible();p.get_by_role('button',name='关闭',exact=True).click()
 assert len(context.request.get('http://localhost:5173/api/decks').json()['decks'])==before
 passed('损坏文件有明确错误，已有文稿保持不变')
 held=[];p.route('**/api/imports/pptx',lambda route:held.append(route));drop('Cancel.pptx',(out/'fixture.pptx').read_bytes());expect(p.get_by_role('dialog',name='导入 PPTX',exact=True)).to_be_visible();p.get_by_role('button',name='取消导入',exact=True).click();expect(p.get_by_role('dialog',name='导入 PPTX',exact=True)).to_have_count(0)
 for route in held:
  try:route.abort()
  except Exception:pass
 p.unroute('**/api/imports/pptx');assert len(context.request.get('http://localhost:5173/api/decks').json()['decks'])==before
 passed('取消等待中的导入关闭对话框，不创建额外文稿')
 assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');assert not errors,errors
 passed('1280 像素窗口无横向溢出，浏览器无运行错误')
 p.screenshot(path=str(out/'verified.png'),full_page=True);browser.close()
(out/'result.json').write_text(json.dumps({'checks':checks},ensure_ascii=False,indent=2))
cleanup=r'''
import {pool} from './apps/api/src/store.ts';const workspace=process.argv[1],user=process.argv[2];try{const rows=(await pool.query('SELECT id,state FROM decks WHERE workspace_id=$1',[workspace])).rows,ids=rows.map(r=>r.id),sources=rows.map(r=>r.state.pptxSource?.id).filter(Boolean);for(const table of ['events','proposals','operations'])await pool.query(`DELETE FROM ${table} WHERE deck_id=ANY($1::text[])`,[ids]);await pool.query('DELETE FROM decks WHERE workspace_id=$1',[workspace]);await pool.query('DELETE FROM assets WHERE workspace_id=$1',[workspace]);await pool.query("DELETE FROM pptx_sources WHERE id=ANY($1::text[]) AND NOT EXISTS(SELECT 1 FROM decks WHERE state->'pptxSource'->>'id'=pptx_sources.id)",[sources]);await pool.query('DELETE FROM workspaces WHERE id=$1',[workspace]);await pool.query('DELETE FROM users WHERE id=$1',[user]);}finally{await pool.end()}
'''
r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',cleanup,user['defaultWorkspaceId'],user['id']],cwd=root,capture_output=True,text=True);assert r.returncode==0,r.stderr
print('PPTX import UI checks complete:',len(checks),flush=True)
