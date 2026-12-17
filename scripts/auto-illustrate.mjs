import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { makeElement, defaultStyle } from '@suslide/document';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const config = JSON.parse(fs.readFileSync('/home/gujing/.config/suslide-connect/default.json', 'utf8'));

function fetchImageBufferViaPython(query) {
  const pyCode = `
import urllib.request, urllib.parse, json, sys, base64

params = {
    'action': 'query',
    'generator': 'search',
    'gsrsearch': sys.argv[1],
    'gsrnamespace': '6',
    'gsrlimit': '5',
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
  console.log(`[智能配图] 检索并抓取高清摄影: "${query}" ...`);
  const img = fetchImageBufferViaPython(query);
  console.log(`[智能配图] 抓取到: ${img.title} (${(img.size / 1024).toFixed(1)} KB)`);
  const uploadRes = await client.callTool({
    name: 'image_upload',
    arguments: { deckId, name, mime: img.mime, data: img.data }
  });
  const text = uploadRes.content?.find(c => c.type === 'text')?.text;
  const asset = JSON.parse(text);
  console.log(`[智能配图] 上传成功: assetId=${asset.id}`);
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
  const slide1 = deck.slides[0];
  console.log('目标页面 Slide 1 ID:', slide1.id);

  // 1. 抓取配图：武汉长江大桥
  const bridgeAsset = await uploadImage(client, config.deckId, '武汉长江大桥全景', 'Wuhan Yangtze River Bridge');
  // 2. 抓取配图：黄鹤楼
  const towerAsset = await uploadImage(client, config.deckId, '江南名楼黄鹤楼', 'Yellow Crane Tower');

  console.log('真实摄影插图搜集完毕，正在构筑精美幻灯片版式...');

  // 构建合规的图片元素
  const heroImageElement = makeElement({
    id: 'el_s1_hero_img',
    type: 'image',
    name: '武汉长江大桥实景',
    assetId: bridgeAsset.id,
    image: { fit: 'cover', crop: { x: 0, y: 0, width: 1, height: 1 } },
    geometry: { x: 670, y: 80, width: 530, height: 320, rotation: 0 },
    style: {
      ...defaultStyle,
      fill: '#FFFFFF',
      fillOpacity: 1,
      stroke: '#CBD5E1',
      strokeWidth: 1,
      opacity: 1,
      shadow: { color: '#0F172A', opacity: 0.12, blur: 14, x: 0, y: 6, rotateWithShape: false }
    }
  });

  const towerImageElement = makeElement({
    id: 'el_s1_tower_img',
    type: 'image',
    name: '千年黄鹤楼',
    assetId: towerAsset.id,
    image: { fit: 'cover', crop: { x: 0, y: 0, width: 1, height: 1 } },
    geometry: { x: 80, y: 300, width: 260, height: 100, rotation: 0 },
    style: {
      ...defaultStyle,
      fill: '#FFFFFF',
      fillOpacity: 1,
      stroke: '#E2E8F0',
      strokeWidth: 1,
      opacity: 1,
      shadow: { color: '#0F172A', opacity: 0.08, blur: 8, x: 0, y: 3, rotateWithShape: false }
    }
  });

  const inspectedObjects = deck.objects.filter(o => o.slideId === slide1.id);
  const findFV = (id, field) => {
    const obj = inspectedObjects.find(o => o.objectId === id);
    return obj?.fieldVersions?.[field] ?? 1;
  };

  const readSet = [
    { targetId: slide1.id, field: 'all', version: slide1.version },
    { targetId: 'el_s1_tag', field: 'style', version: findFV('el_s1_tag', 'style') },
    { targetId: 'el_s1_tag', field: 'geometry', version: findFV('el_s1_tag', 'geometry') },
    { targetId: 'el_s1_title', field: 'style', version: findFV('el_s1_title', 'style') },
    { targetId: 'el_s1_title', field: 'geometry', version: findFV('el_s1_title', 'geometry') },
    { targetId: 'el_s1_subtitle', field: 'style', version: findFV('el_s1_subtitle', 'style') },
    { targetId: 'el_s1_subtitle', field: 'geometry', version: findFV('el_s1_subtitle', 'geometry') },
    { targetId: 'el_s1_card1', field: 'style', version: findFV('el_s1_card1', 'style') },
    { targetId: 'el_s1_card1', field: 'geometry', version: findFV('el_s1_card1', 'geometry') },
    { targetId: 'el_s1_card2', field: 'style', version: findFV('el_s1_card2', 'style') },
    { targetId: 'el_s1_card2', field: 'geometry', version: findFV('el_s1_card2', 'geometry') },
    { targetId: 'el_s1_card3', field: 'style', version: findFV('el_s1_card3', 'style') },
    { targetId: 'el_s1_card3', field: 'geometry', version: findFV('el_s1_card3', 'geometry') }
  ];

  const ops = [
    // 增加右侧大画幅实景摄影
    { type: 'addElement', slideId: slide1.id, element: heroImageElement },
    // 增加左侧黄鹤楼实景摄影
    { type: 'addElement', slideId: slide1.id, element: towerImageElement },
    // 标签
    {
      type: 'setGeometry',
      slideId: slide1.id,
      objectId: 'el_s1_tag',
      geometry: { x: 80, y: 80, width: 230, height: 34, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide1.id,
      objectId: 'el_s1_tag',
      style: {
        fill: '#0284C7',
        fillOpacity: 0.1,
        stroke: '#0284C7',
        strokeWidth: 1,
        color: '#0369A1',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 12,
        bold: true,
        align: 'center',
        valign: 'middle'
      }
    },
    // 大标题
    {
      type: 'setGeometry',
      slideId: slide1.id,
      objectId: 'el_s1_title',
      geometry: { x: 80, y: 130, width: 550, height: 75, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide1.id,
      objectId: 'el_s1_title',
      style: {
        fontSizePt: 46,
        bold: true,
        color: '#0F172A',
        fontFamily: 'Noto Sans CJK SC'
      }
    },
    // 副标题
    {
      type: 'setGeometry',
      slideId: slide1.id,
      objectId: 'el_s1_subtitle',
      geometry: { x: 80, y: 220, width: 550, height: 60, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide1.id,
      objectId: 'el_s1_subtitle',
      style: {
        fontSizePt: 16,
        bold: false,
        color: '#475569',
        fontFamily: 'Noto Sans CJK SC',
        lineHeight: 1.4
      }
    },
    // 底部 3 张卡片
    {
      type: 'setGeometry',
      slideId: slide1.id,
      objectId: 'el_s1_card1',
      geometry: { x: 80, y: 430, width: 350, height: 180, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide1.id,
      objectId: 'el_s1_card1',
      style: {
        fill: '#F0F9FF',
        fillOpacity: 1,
        stroke: '#BAE6FD',
        strokeWidth: 1,
        color: '#0369A1',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 14,
        lineHeight: 1.5,
        shadow: { color: '#0284C7', opacity: 0.08, blur: 8, x: 0, y: 3, rotateWithShape: false }
      }
    },
    {
      type: 'setGeometry',
      slideId: slide1.id,
      objectId: 'el_s1_card2',
      geometry: { x: 460, y: 430, width: 350, height: 180, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide1.id,
      objectId: 'el_s1_card2',
      style: {
        fill: '#F0FDFA',
        fillOpacity: 1,
        stroke: '#99F6E4',
        strokeWidth: 1,
        color: '#0F766E',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 14,
        lineHeight: 1.5,
        shadow: { color: '#0F766E', opacity: 0.08, blur: 8, x: 0, y: 3, rotateWithShape: false }
      }
    },
    {
      type: 'setGeometry',
      slideId: slide1.id,
      objectId: 'el_s1_card3',
      geometry: { x: 840, y: 430, width: 360, height: 180, rotation: 0 }
    },
    {
      type: 'setStyle',
      slideId: slide1.id,
      objectId: 'el_s1_card3',
      style: {
        fill: '#FFFBEB',
        fillOpacity: 1,
        stroke: '#FDE68A',
        strokeWidth: 1,
        color: '#92400E',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 14,
        lineHeight: 1.5,
        shadow: { color: '#92400E', opacity: 0.08, blur: 8, x: 0, y: 3, rotateWithShape: false }
      }
    }
  ];

  console.log('正在执行 proposal_validate 验证提案...');
  const valRes = await client.callTool({
    name: 'proposal_validate',
    arguments: { deckId: config.deckId, readSet, ops }
  });
  console.log('验证结果:', valRes.content?.find(c => c.type === 'text')?.text);

  console.log('正在提交 proposal_create...');
  const idempotencyKey = `prop_cover_${Date.now()}`;
  const propRes = await client.callTool({
    name: 'proposal_create',
    arguments: {
      deckId: config.deckId,
      idempotencyKey,
      title: '封面视觉升级：自动配入武汉长江大桥与黄鹤楼高清摄影，构建专业图文版式',
      readSet,
      ops
    }
  });
  const propText = propRes.content?.find(c => c.type === 'text')?.text;
  console.log('🎉 提案提交成功！', propText);

  await client.close();
}

main().catch(console.error);
