import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { makeElement, defaultStyle } from '@suslide/document';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const config = JSON.parse(fs.readFileSync('/home/gujing/.config/suslide-connect/default.json', 'utf8'));

function fetchImageViaPython(query) {
  const pyCode = `
import urllib.request, urllib.parse, json, sys, base64

params = {
    'action': 'query',
    'generator': 'search',
    'gsrsearch': sys.argv[1],
    'gsrnamespace': '6',
    'gsrlimit': '6',
    'prop': 'imageinfo',
    'iiprop': 'url|size|mime',
    'iiurlwidth': '1280',
    'format': 'json'
}
url = 'https://commons.wikimedia.org/w/api.php?' + urllib.parse.urlencode(params)
req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
with urllib.request.urlopen(req, timeout=12) as resp:
    data = json.loads(resp.read().decode('utf-8'))

found = None
for page in data.get('query', {}).get('pages', {}).values():
    info = page.get('imageinfo', [{}])[0]
    mime = info.get('mime')
    if mime in ('image/jpeg', 'image/png'):
        target_url = info.get('thumburl') or info.get('url')
        found = (page.get('title'), mime, target_url)
        break

if not found:
    sys.exit(1)

title, mime, img_url = found
img_req = urllib.request.Request(img_url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
with urllib.request.urlopen(img_req, timeout=15) as img_resp:
    b = img_resp.read()

result = {
    'title': title,
    'mime': mime,
    'data': base64.b64encode(b).decode('ascii'),
    'size': len(b)
}
print(json.dumps(result))
`;
  const output = execFileSync('python3', ['-c', pyCode, query], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  return JSON.parse(output.trim());
}

async function uploadImage(client, deckId, name, query) {
  console.log(`[智能搜图] 正在检索: "${query}" ...`);
  const img = fetchImageViaPython(query);
  console.log(`[智能搜图] 抓取到: ${img.title} (${(img.size / 1024).toFixed(1)} KB)`);
  const uploadRes = await client.callTool({
    name: 'image_upload',
    arguments: { deckId, name, mime: img.mime, data: img.data }
  });
  const asset = JSON.parse(uploadRes.content.find(c => c.type === 'text').text);
  console.log(`[智能搜图] 上传成功: assetId=${asset.id}`);
  return asset;
}

async function main() {
  const client = new Client({ name: config.agentName, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${config.token}` } }
  }));

  const inspectRes = await client.callTool({
    name: 'presentation_inspect',
    arguments: { deckId: config.deckId }
  });
  const deck = JSON.parse(inspectRes.content.find(c => c.type === 'text').text);

  // 1. 为 Slide 3 (历史文脉 · 千年楚韵与近代风云) 配图
  const slide3 = deck.slides[2];
  console.log(`\n=================== 正在为第 3 页 (${slide3.name}) 配图 ===================`);
  const towerCloseAsset = await uploadImage(client, config.deckId, '黄鹤楼特写', 'Wuhan Yellow Crane Tower');
  const wuchangUprisingAsset = await uploadImage(client, config.deckId, '武昌首义红楼', 'Wuchang Uprising');

  const s3ObjMap = new Map(deck.objects.filter(o => o.slideId === slide3.id).map(o => [o.objectId, o]));
  const s3FindFV = (id, field) => s3ObjMap.get(id)?.fieldVersions?.[field] ?? 1;

  const s3ReadSet = [
    { targetId: slide3.id, field: 'all', version: slide3.version },
    { targetId: 'el_s3_left_card', field: 'geometry', version: s3FindFV('el_s3_left_card', 'geometry') },
    { targetId: 'el_s3_left_card', field: 'style', version: s3FindFV('el_s3_left_card', 'style') },
    { targetId: 'el_s3_right_top', field: 'geometry', version: s3FindFV('el_s3_right_top', 'geometry') },
    { targetId: 'el_s3_right_top', field: 'style', version: s3FindFV('el_s3_right_top', 'style') },
    { targetId: 'el_s3_right_mid', field: 'geometry', version: s3FindFV('el_s3_right_mid', 'geometry') },
    { targetId: 'el_s3_right_mid', field: 'style', version: s3FindFV('el_s3_right_mid', 'style') },
    { targetId: 'el_s3_bottom', field: 'geometry', version: s3FindFV('el_s3_bottom', 'geometry') },
    { targetId: 'el_s3_bottom', field: 'style', version: s3FindFV('el_s3_bottom', 'style') }
  ];

  const s3Ops = [
    // 左侧：黄鹤楼大画幅图 (x: 80, y: 130, w: 460, h: 250)
    {
      type: 'addElement',
      slideId: slide3.id,
      element: makeElement({
        id: 'el_s3_img_tower',
        type: 'image',
        name: '黄鹤楼雄姿',
        assetId: towerCloseAsset.id,
        geometry: { x: 80, y: 130, width: 460, height: 250, rotation: 0 },
        style: { ...defaultStyle, fill: '#FFFFFF', stroke: '#CBD5E1', strokeWidth: 1, shadow: { color: '#0F172A', opacity: 0.12, blur: 10, x: 0, y: 4, rotateWithShape: false } }
      })
    },
    // 左侧下方卡片 (x: 80, y: 400, w: 460, h: 240)
    {
      type: 'setGeometry',
      slideId: slide3.id,
      objectId: 'el_s3_left_card',
      geometry: { x: 80, y: 400, width: 460, height: 240, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide3.id,
      objectId: 'el_s3_left_card',
      style: { fill: '#FFFBEB', fillOpacity: 1, stroke: '#FDE68A', strokeWidth: 1, color: '#92400E', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.6 }
    },
    // 右侧辛亥首义图片 (x: 570, y: 130, w: 260, h: 160)
    {
      type: 'addElement',
      slideId: slide3.id,
      element: makeElement({
        id: 'el_s3_img_redlou',
        type: 'image',
        name: '首义红楼',
        assetId: wuchangUprisingAsset.id,
        geometry: { x: 570, y: 130, width: 260, height: 160, rotation: 0 },
        style: { ...defaultStyle, fill: '#FFFFFF', stroke: '#CBD5E1', strokeWidth: 1, shadow: { color: '#0F172A', opacity: 0.1, blur: 8, x: 0, y: 3, rotateWithShape: false } }
      })
    },
    // 右侧首义文字卡片 (x: 850, y: 130, w: 350, h: 160)
    {
      type: 'setGeometry',
      slideId: slide3.id,
      objectId: 'el_s3_right_mid',
      geometry: { x: 850, y: 130, width: 350, height: 160, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide3.id,
      objectId: 'el_s3_right_mid',
      style: { fill: '#FEF2F2', fillOpacity: 1, stroke: '#FECACA', strokeWidth: 1, color: '#991B1B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.5 }
    },
    // 右中琴台卡片 (x: 570, y: 310, w: 630, h: 150)
    {
      type: 'setGeometry',
      slideId: slide3.id,
      objectId: 'el_s3_right_top',
      geometry: { x: 570, y: 310, width: 630, height: 150, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide3.id,
      objectId: 'el_s3_right_top',
      style: { fill: '#F0FDFA', fillOpacity: 1, stroke: '#99F6E4', strokeWidth: 1, color: '#0F766E', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.5 }
    },
    // 右下开埠卡片 (x: 570, y: 480, w: 630, h: 160)
    {
      type: 'setGeometry',
      slideId: slide3.id,
      objectId: 'el_s3_bottom',
      geometry: { x: 570, y: 480, width: 630, height: 160, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide3.id,
      objectId: 'el_s3_bottom',
      style: { fill: '#F8FAFC', fillOpacity: 1, stroke: '#CBD5E1', strokeWidth: 1, color: '#1E293B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.5 }
    }
  ];

  console.log('提交第 3 页历史文脉图文排版提案...');
  const s3Prop = await client.callTool({
    name: 'proposal_create',
    arguments: {
      deckId: config.deckId,
      idempotencyKey: `prop_s3_${Date.now()}`,
      title: '历史文脉图文升级：配入黄鹤楼与辛亥首义红楼实景图，打造左右主次图文布局',
      readSet: s3ReadSet,
      ops: s3Ops
    }
  });
  console.log('第 3 页提案结果:', s3Prop.content.find(c => c.type === 'text').text);

  await client.close();
}

main().catch(console.error);
