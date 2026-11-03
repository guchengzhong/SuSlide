"""Browser regression checks for editable WPS DrawingML clipboard objects.

Uses small synthetic Office payloads; does not touch the host clipboard or user decks.
"""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import base64
import io
from playwright.sync_api import sync_playwright


def drawing(shapes, theme=None, files=None):
    buffer = io.BytesIO()
    with ZipFile(buffer, 'w', ZIP_DEFLATED) as archive:
        archive.writestr('clipboard/drawings/drawing1.xml', f'''
<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:lc="http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas">
 <lc:lockedCanvas>{shapes}</lc:lockedCanvas>
</a:graphic>''')
        if theme:
            archive.writestr('clipboard/theme/theme1.xml', theme)
        for name,content in (files or {}).items():
            archive.writestr(name,content)
    return base64.b64encode(buffer.getvalue()).decode()


def shape(name, props, body='', textbox=False):
    return f'''<a:sp><a:nvSpPr><a:cNvPr id="1" name="{name}"/>
<a:cNvSpPr {'txBox="1"' if textbox else ''}/></a:nvSpPr><a:spPr>{props}</a:spPr>{body}</a:sp>'''


transform = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1905000"/></a:xfrm>'
rect = '<a:prstGeom prst="rect"/>'
no_paint = '<a:noFill/><a:ln w="0"><a:noFill/></a:ln>'
body = '''<a:txBody><a:bodyPr lIns="0" rIns="0" tIns="0" bIns="0"/>
<a:lstStyle><a:lvl1pPr><a:defRPr sz="1800"><a:latin typeface="Arial"/></a:defRPr></a:lvl1pPr></a:lstStyle>
<a:p><a:r><a:rPr b="1" i="1" u="sng" sz="3000"><a:solidFill><a:srgbClr val="7855A0"/></a:solidFill>
<a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>import</a:t></a:r>
<a:r><a:rPr/><a:t> plain_text</a:t></a:r></a:p></a:txBody>'''

with sync_playwright() as pw:
    executable = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))[-1]
    browser = pw.chromium.launch(executable_path=str(executable), args=['--no-sandbox'])
    page = browser.new_page()
    page.goto('http://localhost:5173', wait_until='networkidle')

    def parse(shapes, theme=None, preview=False, files=None):
        return page.evaluate('''async ({data,preview}) => {
          const {officeClipboard}=await import('/src/officeClipboard.ts');
          const requests=[],uploads=[];
          try {const result=await officeClipboard(data,async file=>{if(!preview)throw new Error('Unexpected upload');uploads.push({name:file.name,type:file.type});return {id:'preview_'+uploads.length}},preview?async(objects,count)=>{requests.push({objects,count});return objects.map(()=>({image:btoa('synthetic preview bytes')}))}:undefined);return {...result,requests,uploads}}
          catch(e) {return {error:e.message,name:e.name}}
        }''', {'data': drawing(shapes, theme, files), 'preview': preview})

    result = parse(shape('WPS code text', transform + rect + no_paint, body))
    assert [e['type'] for e in result['elements']] == ['text'], result
    assert result['elements'][0]['text'] == 'import plain_text'
    print('PASS: borderless unfilled WPS text remains editable without txBox')

    runs = result['elements'][0]['paragraphs'][0]['runs']
    assert runs[0]['style']['fontFamily'] == 'Arial'
    assert runs[0]['style']['bold'] and runs[0]['style']['italic'] and runs[0]['style']['underline']
    assert runs[0]['style']['fontSizePt'] == 30 and runs[0]['style']['color'].upper() == '#7855A0'
    assert not any(runs[1]['style'][key] for key in ['bold', 'italic', 'underline'])
    assert runs[1]['style']['fontSizePt'] == 18 and runs[1]['style']['color'] == '#000000'
    print('PASS: plain runs do not inherit the first run’s bold, italic, underline, size or color')
    print('PASS: Latin text uses its Latin font even when an East Asian font is present')

    theme = '''<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements>
<a:fontScheme name="Test"><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/>
<a:font script="Hans" typeface="Microsoft YaHei"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>'''
    chinese = body.replace('>import<', '>中文<').replace('typeface="Microsoft YaHei"', 'typeface="+mn-ea"')
    result = parse(shape('Chinese', transform + rect + no_paint, chinese), theme)
    assert result['elements'][0]['paragraphs'][0]['runs'][0]['style']['fontFamily'] == 'Microsoft YaHei'
    print('PASS: Chinese theme fonts resolve through the Hans fallback')

    full_slide = '<a:xfrm rot="10800000" flipV="1"><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm>'
    result = parse(shape('Flipped background', full_slide + rect + '<a:solidFill><a:srgbClr val="065879"/></a:solidFill>'))
    geometry = result['elements'][0]['geometry']
    assert result['elements'][0]['type'] == 'rect' and all(abs(geometry[k]-v)<.001 for k,v in {'x':0,'y':0,'width':1280,'height':720,'rotation':180}.items())
    print('PASS: symmetric flipped shapes remain native and an existing slide is not shrunk')

    line = '''<a:xfrm flipV="1"><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm>
<a:prstGeom prst="straightConnector1"/><a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill>
<a:tailEnd type="triangle"/></a:ln>'''
    result = parse(shape('Arrow', line))
    arrow = result['elements'][0]['connector']
    assert result['elements'][0]['type'] == 'line' and arrow['endArrow']
    assert arrow['end']['x'] > arrow['start']['x'] and arrow['end']['y'] < arrow['start']['y']
    print('PASS: flipped straight connectors preserve the actual endpoint direction')
    reversed_arrow = parse(shape('Head arrow', line.replace('tailEnd', 'headEnd')))['elements'][0]['connector']
    assert reversed_arrow['start'] == arrow['start'] and reversed_arrow['end'] == arrow['end'] and reversed_arrow['startArrow'] and not reversed_arrow['endArrow']
    print('PASS: an arrow at the start preserves both endpoint positions')

    custom = shape('Custom icon', transform + '<a:custGeom/>')
    result = parse(shape('Text', transform + rect + no_paint, body) + custom)
    assert result['name'] == 'OfficeClipboardError' and 'Custom icon' in result['error'] and '自定义路径' in result['error']
    print('PASS: mixed unsupported selections identify the object instead of silently dropping it')
    result = parse(shape('Double arrow', line.replace('<a:tailEnd', '<a:headEnd type="triangle"/><a:tailEnd')))
    assert result['elements'][0]['connector']['startArrow'] and result['elements'][0]['connector']['endArrow']
    print('PASS: double arrows preserve both native arrowheads')

    result = parse(shape('Text', transform + rect + no_paint, body) + custom, preview=True)
    assert [e['type'] for e in result['elements']] == ['text','image']
    assert result['elements'][0]['text'] == 'import plain_text' and result['elements'][1]['officeFallback']
    assert len(result['uploads']) == 1 and result['requests'][0]['objects'][0]['path'] == [1] and result['requests'][0]['count'] == 2
    print('PASS: only the unsupported object becomes an image, preserving editable text and order')

    result = parse(shape('Complex label', transform + '<a:prstGeom prst="star5"/><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>', body), preview=True)
    assert [e['type'] for e in result['elements']] == ['image','text']
    assert result['requests'][0]['objects'][0]['hideText'] and len(result['groups']) == 1
    print('PASS: unsupported shapes retain independent text without rendering a duplicate behind it')

    border = parse(shape('Outline', transform + rect + '<a:noFill/><a:ln w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>'))['elements'][0]
    assert border['type'] == 'rect' and border['style']['fillOpacity'] == 0 and border['style']['strokeWidth'] > 0
    print('PASS: transparent outlined shapes stay native')

    vector = '<a:custGeom><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:cubicBezTo><a:pt x="25" y="0"/><a:pt x="75" y="100"/><a:pt x="100" y="100"/></a:cubicBezTo><a:close/></a:path></a:pathLst></a:custGeom>'
    result = parse(shape('Icon', transform + vector + '<a:solidFill><a:srgbClr val="000000"/></a:solidFill>'))
    assert result['elements'][0]['type'] == 'path' and result['elements'][0]['path'][0]['commands'][1]['type'] == 'C' and not result['uploads']
    print('PASS: custom Bézier icons become editable native vector geometry')

    group = '<a:grpSp><a:nvGrpSpPr><a:cNvPr id="10" name="Mixed group"/></a:nvGrpSpPr><a:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1905000"/><a:chOff x="0" y="0"/><a:chExt cx="3810000" cy="1905000"/></a:xfrm></a:grpSpPr>' + shape('Text',transform+rect+no_paint,body) + custom + '</a:grpSp>'
    result=parse(group,preview=True)
    assert [e['type'] for e in result['elements']]==['text','image'] and result['requests'][0]['objects'][0]['path']==[0,1] and len(result['groups'])==1
    print('PASS: one unsupported group member does not flatten the group’s text')

    small_transform='<a:xfrm><a:off x="0" y="0"/><a:ext cx="400" cy="200"/></a:xfrm>'
    grouped_label=shape('Small-coordinate label',small_transform+rect+'<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>',body.replace('lIns="0"','lIns="114300"').replace('rIns="0"','rIns="114300"'))
    arbitrary_units='<a:grpSp><a:nvGrpSpPr><a:cNvPr id="10" name="Unit conversion"/></a:nvGrpSpPr><a:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1905000"/><a:chOff x="0" y="0"/><a:chExt cx="400" cy="200"/></a:xfrm></a:grpSpPr>'+grouped_label+'</a:grpSp>'
    result=parse(arbitrary_units);background,text=result['elements']
    assert background['style']['strokeWidth']==2 and text['paragraphs'][0]['runs'][0]['style']['fontSizePt']==30
    assert abs(text['geometry']['width']-376)<.001 and abs(text['geometry']['x']-background['geometry']['x']-12)<.001
    print('PASS: arbitrary group coordinates do not rescale absolute font sizes, insets or line widths')

    frame='''<a:graphicFrame><a:nvGraphicFramePr><a:cNvPr id="50" name="Data chart"/></a:nvGraphicFramePr>
<a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="chart1"/></a:graphicData></a:graphic>'''+transform+'</a:graphicFrame>'
    chart='''<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:tx><c:v>收入</c:v></c:tx><c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>一月</c:v></c:pt><c:pt idx="1"><c:v>二月</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="1"><c:v>23</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>'''
    files={'clipboard/drawings/_rels/drawing1.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="chart1" Target="../charts/chart1.xml"/></Relationships>','clipboard/charts/chart1.xml':chart}
    result=parse(frame,files=files)
    assert result['elements'][0]['type']=='chart' and result['elements'][0]['chart']['categories']==['一月','二月'] and result['elements'][0]['chart']['series'][0]['values']==[12,23] and not result['uploads']
    print('PASS: supported Office chart caches retain editable categories and series values')
    browser.close()
