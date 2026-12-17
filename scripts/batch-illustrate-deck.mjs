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

  // 1. 为 Slide 2 (城市概览 · 三镇格局) 搜集配图并设计图文并茂的三列卡片版式
  const slide2 = deck.slides[1];
  console.log(`\n=================== 正在为第 2 页 (${slide2.name}) 配图 ===================`);
  const wuchangAsset = await uploadImage(client, config.deckId, '武昌名胜', 'Wuhan Yellow Crane Tower');
  const hankouAsset = await uploadImage(client, config.deckId, '汉口风貌', 'Jianghan Road Wuhan');
  const hanyangAsset = await uploadImage(client, config.deckId, '汉阳风貌', 'Wuhan Yangtze River');

  // 构建 Slide 2 提案
  const s2ObjMap = new Map(deck.objects.filter(o => o.slideId === slide2.id).map(o => [o.objectId, o]));
  const s2FindFV = (id, field) => s2ObjMap.get(id)?.fieldVersions?.[field] ?? 1;

  const s2ReadSet = [
    { targetId: slide2.id, field: 'all', version: slide2.version },
    { targetId: 'el_s2_wuchang', field: 'geometry', version: s2FindFV('el_s2_wuchang', 'geometry') },
    { targetId: 'el_s2_wuchang', field: 'style', version: s2FindFV('el_s2_wuchang', 'style') },
    { targetId: 'el_s2_hankou', field: 'geometry', version: s2FindFV('el_s2_hankou', 'geometry') },
    { targetId: 'el_s2_hankou', field: 'style', version: s2FindFV('el_s2_hankou', 'style') },
    { targetId: 'el_s2_hanyang', field: 'geometry', version: s2FindFV('el_s2_hanyang', 'geometry') },
    { targetId: 'el_s2_hanyang', field: 'style', version: s2FindFV('el_s2_hanyang', 'style') }
  ];

  const s2Ops = [
    // 3 张图文并茂的顶部插图 (y: 160, h: 180)
    {
      type: 'addElement',
      slideId: slide2.id,
      element: makeElement({
        id: 'el_s2_img_wuchang',
        type: 'image',
        name: '武昌风貌图',
        assetId: wuchangAsset.id,
        geometry: { x: 80, y: 160, width: 350, height: 180, rotation: 0 },
        style: { ...defaultStyle, fill: '#FFFFFF', stroke: '#CBD5E1', strokeWidth: 1, shadow: { color: '#0F172A', opacity: 0.1, blur: 8, x: 0, y: 4, rotateWithShape: false } }
      })
    },
    {
      type: 'addElement',
      slideId: slide2.id,
      element: makeElement({
        id: 'el_s2_img_hankou',
        type: 'image',
        name: '汉口风貌图',
        assetId: hankouAsset.id,
        geometry: { x: 465, y: 160, width: 350, height: 180, rotation: 0 },
        style: { ...defaultStyle, fill: '#FFFFFF', stroke: '#CBD5E1', strokeWidth: 1, shadow: { color: '#0F172A', opacity: 0.1, blur: 8, x: 0, y: 4, rotateWithShape: false } }
      })
    },
    {
      type: 'addElement',
      slideId: slide2.id,
      element: makeElement({
        id: 'el_s2_img_hanyang',
        type: 'image',
        name: '汉阳风貌图',
        assetId: hanyangAsset.id,
        geometry: { x: 850, y: 160, width: 350, height: 180, rotation: 0 },
        style: { ...defaultStyle, fill: '#FFFFFF', stroke: '#CBD5E1', strokeWidth: 1, shadow: { color: '#0F172A', opacity: 0.1, blur: 8, x: 0, y: 4, rotateWithShape: false } }
      })
    },
    // 下方三镇介绍卡片下移接在插图下方 (y: 355, h: 290)
    {
      type: 'setGeometry',
      slideId: slide2.id,
      objectId: 'el_s2_wuchang',
      geometry: { x: 80, y: 355, width: 350, height: 290, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide2.id,
      objectId: 'el_s2_wuchang',
      style: { fill: '#F8FAFC', fillOpacity: 1, stroke: '#CBD5E1', strokeWidth: 1, color: '#1E293B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.6 }
    },
    {
      type: 'setGeometry',
      slideId: slide2.id,
      objectId: 'el_s2_hankou',
      geometry: { x: 465, y: 355, width: 350, height: 290, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide2.id,
      objectId: 'el_s2_hankou',
      style: { fill: '#F0FDFA', fillOpacity: 1, stroke: '#CCFBF1', strokeWidth: 1, color: '#0F766E', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.6 }
    },
    {
      type: 'setGeometry',
      slideId: slide2.id,
      objectId: 'el_s2_hanyang',
      geometry: { x: 850, y: 355, width: 350, height: 290, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide2.id,
      objectId: 'el_s2_hanyang',
      style: { fill: '#FFFBEB', fillOpacity: 1, stroke: '#FEF3C7', strokeWidth: 1, color: '#92400E', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.6 }
    }
  ];

  console.log('提交第 2 页三镇格局图文排版提案...');
  const s2Prop = await client.callTool({
    name: 'proposal_create',
    arguments: {
      deckId: config.deckId,
      idempotencyKey: `prop_s2_${Date.now()}`,
      title: '三镇格局图文排版：为武昌、汉口、汉阳匹配高清风光图，打造专业卡片画廊',
      readSet: s2ReadSet,
      ops: s2Ops
    }
  });
  console.log('第 2 页提案结果:', s2Prop.content.find(c => c.type === 'text').text);

  // 2. 为 Slide 5 (烟火生态 · 寻味江城与国际湿地之都) 搜集热干面与东湖湿地配图
  const slide5 = deck.slides[4];
  console.log(`\n=================== 正在为第 5 页 (${slide5.name}) 配图 ===================`);
  const noodlesAsset = await uploadImage(client, config.deckId, '武汉热干面特写', 'Hot dry noodles');
  const wetlandAsset = await uploadImage(client, config.deckId, '东湖湿地风光', 'Wuhan East Lake');

  const s5ObjMap = new Map(deck.objects.filter(o => o.slideId === slide5.id).map(o => [o.objectId, o]));
  const s5FindFV = (id, field) => s5ObjMap.get(id)?.fieldVersions?.[field] ?? 1;

  const s5ReadSet = [
    { targetId: slide5.id, field: 'all', version: slide5.version },
    { targetId: 'el_s5_food', field: 'geometry', version: s5FindFV('el_s5_food', 'geometry') },
    { targetId: 'el_s5_food', field: 'style', version: s5FindFV('el_s5_food', 'style') },
    { targetId: 'el_s5_nature', field: 'geometry', version: s5FindFV('el_s5_nature', 'geometry') },
    { targetId: 'el_s5_nature', field: 'style', version: s5FindFV('el_s5_nature', 'style') },
    { targetId: 'el_s5_closing', field: 'geometry', version: s5FindFV('el_s5_closing', 'geometry') },
    { targetId: 'el_s5_closing', field: 'style', version: s5FindFV('el_s5_closing', 'style') }
  ];

  const s5Ops = [
    // 左侧热干面真实图片 (x: 80, y: 160, w: 260, h: 360)
    {
      type: 'addElement',
      slideId: slide5.id,
      element: makeElement({
        id: 'el_s5_img_noodles',
        type: 'image',
        name: '热干面美食图',
        assetId: noodlesAsset.id,
        geometry: { x: 80, y: 160, width: 260, height: 360, rotation: 0 },
        style: { ...defaultStyle, fill: '#FFFFFF', stroke: '#CBD5E1', strokeWidth: 1, shadow: { color: '#0F172A', opacity: 0.1, blur: 10, x: 0, y: 4, rotateWithShape: false } }
      })
    },
    // 左侧美食文字卡片 (x: 360, y: 160, w: 260, h: 360)
    {
      type: 'setGeometry',
      slideId: slide5.id,
      objectId: 'el_s5_food',
      geometry: { x: 360, y: 160, width: 260, height: 360, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide5.id,
      objectId: 'el_s5_food',
      style: { fill: '#FFFBEB', fillOpacity: 1, stroke: '#FDE68A', strokeWidth: 1, color: '#92400E', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.6 }
    },
    // 右侧东湖湿地实景图 (x: 660, y: 160, w: 260, h: 360)
    {
      type: 'addElement',
      slideId: slide5.id,
      element: makeElement({
        id: 'el_s5_img_wetland',
        type: 'image',
        name: '东湖湿地实景',
        assetId: wetlandAsset.id,
        geometry: { x: 660, y: 160, width: 260, height: 360, rotation: 0 },
        style: { ...defaultStyle, fill: '#FFFFFF', stroke: '#CBD5E1', strokeWidth: 1, shadow: { color: '#0F172A', opacity: 0.1, blur: 10, x: 0, y: 4, rotateWithShape: false } }
      })
    },
    // 右侧生态湿地文字卡片 (x: 940, y: 160, w: 260, h: 360)
    {
      type: 'setGeometry',
      slideId: slide5.id,
      objectId: 'el_s5_nature',
      geometry: { x: 940, y: 160, width: 260, height: 360, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide5.id,
      objectId: 'el_s5_nature',
      style: { fill: '#F0FDF4', fillOpacity: 1, stroke: '#BBF7D0', strokeWidth: 1, color: '#166534', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, lineHeight: 1.6 }
    },
    // 底部横幅优化
    {
      type: 'setGeometry',
      slideId: slide5.id,
      objectId: 'el_s5_closing',
      geometry: { x: 80, y: 550, width: 1120, height: 90, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide5.id,
      objectId: 'el_s5_closing',
      style: { fill: '#0F172A', fillOpacity: 0.95, stroke: '#1E293B', strokeWidth: 1, color: '#F8FAFC', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: true, align: 'center', valign: 'middle', lineHeight: 1.5, shadow: { color: '#000000', opacity: 0.15, blur: 12, x: 0, y: 4, rotateWithShape: false } }
    }
  ];

  console.log('提交第 5 页烟火生态图文排版提案...');
  const s5Prop = await client.callTool({
    name: 'proposal_create',
    arguments: {
      deckId: config.deckId,
      idempotencyKey: `prop_s5_${Date.now()}`,
      title: '烟火与生态图文升级：配入武汉热干面与东湖湿地实景，打造双组图文对比版式',
      readSet: s5ReadSet,
      ops: s5Ops
    }
  });
  console.log('第 5 页提案结果:', s5Prop.content.find(c => c.type === 'text').text);

  await client.close();
}

main().catch(console.error);
