import { createRoot } from 'react-dom/client';
import '../styles.css';
import Lab from './Lab';
import { ThemeToggle } from '../theme';

createRoot(document.getElementById('root')!).render(<main className="lab-standalone">
  <header className="offline-heading"><div className="brand"><img src={document.querySelector<HTMLLinkElement>('link[rel=icon]')?.href} alt=""/>配置研究室</div><ThemeToggle/></header>
  <Lab/>
</main>);
