import { createRoot } from 'react-dom/client';
import { AuthShell } from './AuthShell.tsx';
import './styles.css';

await Promise.all([
  document.fonts.load('400 16px "Noto Sans CJK SC"'),
  document.fonts.load('700 16px "Noto Sans CJK SC"'),
]);
createRoot(document.getElementById('root')!).render(<AuthShell />);
