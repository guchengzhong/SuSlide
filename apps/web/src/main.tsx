import { createRoot } from 'react-dom/client';
import { AuthShell } from './AuthShell.tsx';
import { ShareView } from './ShareView.tsx';
import './styles.css';

await Promise.all([
  document.fonts.load('400 16px "Noto Sans CJK SC"'),
  document.fonts.load('700 16px "Noto Sans CJK SC"'),
]);
const share=location.pathname.startsWith('/share/')?(location.pathname.match(/^\/share\/([^/]+)\/?$/)?.[1]??'invalid'):null;
if(share)document.body.classList.add('share-mode');
createRoot(document.getElementById('root')!).render(share?<ShareView token={share}/>:<AuthShell />);
