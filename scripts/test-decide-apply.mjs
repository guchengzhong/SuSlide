import pg from 'pg';
import crypto from 'node:crypto';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function run() {
  const proposalId = 'proposal_69464ca258eb4a87b3f1';
  console.log('=== 测试原地采纳接口 /api/proposals/:id/apply ===');

  const editorToken = process.env.SUSLIDE_EDITOR_TOKEN;
  const idempotencyKey = `apply_${crypto.randomBytes(4).toString('hex')}`;
  const response = await fetch(`http://127.0.0.1:3001/api/proposals/${proposalId}/apply`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${editorToken}`
    },
    body: JSON.stringify({ idempotencyKey })
  });

  const resJson = await response.json();
  console.log('HTTP Status:', response.status);
  console.log('Response:', JSON.stringify(resJson, null, 2));

  // 验证数据库中文稿与提案状态
  const { rows: [p] } = await pool.query('SELECT record FROM proposals WHERE id = $1', [proposalId]);
  console.log('\n提案最新状态:', p.record.status);

  const { rows: [d] } = await pool.query('SELECT state FROM decks WHERE id = $1', [p.record.deckId]);
  const newElement = d.state.slides[0].elements.find(e => e.id === 'ghost_card_4bfa86');
  console.log('采纳后正式文稿是否包含新增幽灵卡片:', Boolean(newElement));
  if (newElement) {
    console.log('元素 ID:', newElement.id);
    console.log('元素名称:', newElement.name);
    console.log('元素位置:', newElement.geometry);
  }

  await pool.end();
}

run().catch(console.error);
