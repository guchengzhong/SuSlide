import { createRoot } from 'react-dom/client';
import { AuthShell } from './AuthShell.tsx';
import { ShareView } from './ShareView.tsx';
import './styles.css';
import './ChatMarkdown.css';
import './FindReplaceDialog.css';

const share=location.pathname.startsWith('/share/')?(location.pathname.match(/^\/share\/([^/]+)\/?$/)?.[1]??'invalid'):null;
if(share)document.body.classList.add('share-mode');
createRoot(document.getElementById('root')!).render(share?<ShareView token={share}/>:<AuthShell />);
