import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { api, clearAssetCache, setApiUser, type Session } from './api.ts';
const Editor = lazy(async () => {
  // The canvas measures text on mount. Login and shared PNG previews can render immediately.
  const [module] = await Promise.all([
    import('./App.tsx'),
    Promise.allSettled([
      document.fonts.load('400 16px "Noto Sans CJK SC"'),
      document.fonts.load('700 16px "Noto Sans CJK SC"'),
    ]),
  ]);
  return { default: module.App };
});
export const roleLabels = { owner: '所有者', editor: '编辑者', commenter: '评论者', viewer: '查看者' };
export function AuthShell() {
  const [session, setSession] = useState<Session | null>(null), [loading, setLoading] = useState(true), [registering, setRegistering] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [username, setUsername] = useState(''), [name, setName] = useState(''), [password, setPassword] = useState(''), [invite, setInvite] = useState(new URL(location.href).searchParams.get('invite')), [joining, setJoining] = useState(false);
  const sessionRef = useRef<Session | null>(null), attemptedInvite = useRef(''), sessionGeneration = useRef(0);
  function install(value: Session | null) { sessionGeneration.current++; if (sessionRef.current?.user.id !== value?.user.id) clearAssetCache(); sessionRef.current = value; setApiUser(value?.user.id ?? null); setSession(value); }
  async function refresh() { const generation = ++sessionGeneration.current, value = await api<Session | { user: null }>('/api/auth/session'); if (generation === sessionGeneration.current) install(value.user ? value as Session : null); }
  useEffect(() => {
    void refresh().catch(e => setError(e.message)).finally(() => setLoading(false));
    const update = () => { void refresh().catch(e => setError(e.message)); };
    const storage = (e: StorageEvent) => { if (e.key === 'mappt.auth.changed') update(); };
    window.addEventListener('mappt.auth.expired', update); window.addEventListener('mappt.access.changed', update); window.addEventListener('storage', storage);
    return () => { window.removeEventListener('mappt.auth.expired', update); window.removeEventListener('mappt.access.changed', update); window.removeEventListener('storage', storage); };
  }, []);
  useEffect(() => {
    if (!session || !invite || attemptedInvite.current === `${session.user.id}:${invite}`) return;
    attemptedInvite.current = `${session.user.id}:${invite}`; setJoining(true); setError('');
    void api<{ workspaceId: string }>('/api/invites/accept', { method: 'POST', body: JSON.stringify({ token: invite }) }).then(async result => {
      localStorage.setItem(`mappt.workspace.${session.user.id}`, result.workspaceId); const url = new URL(location.href); url.searchParams.delete('invite'); history.replaceState(null, '', url); setInvite(null); await refresh();
    }).catch(e => setError(e.message)).finally(() => setJoining(false));
  }, [session?.user.id, invite]);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (busy) return; setBusy(true); setError('');
    try { const value = await api<Session>(registering ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify({ username, name, password }) }); install(value); setRegistering(false); setPassword(''); localStorage.setItem('mappt.auth.changed', crypto.randomUUID()); }
    catch (e) { setError(e instanceof Error ? e.message : '登录失败'); }
    finally { setBusy(false); }
  }
  async function logout() { await api('/api/auth/logout', { method: 'POST', body: '{}' }); install(null); setRegistering(false); setPassword(''); setError(''); localStorage.setItem('mappt.auth.changed', crypto.randomUUID()); }
  const pending = <div className="auth-screen" role="status"><LoaderCircle size={24} className="spin" /><p>{joining ? '正在加入工作空间…' : '正在打开工作空间…'}</p></div>;
  if (loading || joining) return pending;
  if (session && (!invite || !error)) return <Suspense fallback={pending}><Editor key={session.user.id} session={session} onLogout={logout} refreshSession={refresh} /></Suspense>;
  if (session && invite && error) return <div className="auth-screen"><div className="auth-card"><h1>邀请暂不可用</h1><p role="alert">{error}</p><button className="primary-button" onClick={() => { const url = new URL(location.href); url.searchParams.delete('invite'); history.replaceState(null, '', url); setInvite(null); setError(''); }}>进入我的工作空间</button><button onClick={() => { void logout().catch(e => setError(e.message)); }}>切换账号</button></div></div>;
  return <div className="auth-screen"><form className="auth-card" onSubmit={submit}><div className="auth-brand"><img src="/suslide.svg" alt="" width="36" height="36" /><strong>SuSlide</strong><span>速 Slide · 智能演示</span></div><h1>{registering ? '创建账号' : '登录工作空间'}</h1><p>{invite ? '登录后接受协作邀请。' : registering ? '创建自己的工作空间，也可接受团队邀请。' : '让每一页，事半功倍。'}</p>
    <label>用户名<input aria-label="登录用户名" autoComplete="username" required minLength={3} maxLength={60} pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{2,59}" value={username} onChange={e => setUsername(e.target.value)} disabled={busy} placeholder="英文字母、数字、点或下划线" /></label>{registering && <label>显示名称<input aria-label="账号显示名称" autoComplete="nickname" required maxLength={80} value={name} onChange={e => setName(e.target.value)} disabled={busy} /></label>}<label>密码<input aria-label="登录密码" type="password" autoComplete={registering ? 'new-password' : 'current-password'} required minLength={registering ? 10 : 1} maxLength={256} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} /></label>
    {error && <div className="auth-error" role="alert">{error}</div>}<button className="primary-button" type="submit" disabled={busy}>{busy ? '正在处理…' : registering ? '创建账号并登录' : '登录'}</button><button className="auth-switch" type="button" disabled={busy} onClick={() => { setRegistering(v => !v); setError(''); }}>{registering ? '已有账号，返回登录' : '注册新账号'}</button>
  </form><p className="auth-footnote">Less effort. Better slides.</p></div>;
}
