import { useSyncExternalStore } from 'react';
import { Moon, Sun } from 'lucide-react';

const key = 'portfolio-studio.theme';
const readTheme = () => document.documentElement.dataset.theme === 'light' ? 'light' as const : 'dark' as const;

function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f6f7f8' : '#121313');
  window.dispatchEvent(new Event(key));
}

try {
  applyTheme(window.localStorage.getItem(key) === 'light' ? 'light' : 'dark');
} catch { applyTheme('dark'); }

function subscribe(update: () => void) {
  window.addEventListener(key, update);
  return () => window.removeEventListener(key, update);
}

export function useTheme() {
  return useSyncExternalStore(subscribe, readTheme);
}

export function ThemeToggle() {
  const dark = useTheme() === 'dark';
  const label = dark ? '切换到浅色模式' : '切换到深色模式';
  const toggle = () => {
    const next = dark ? 'light' : 'dark';
    applyTheme(next);
    try { window.localStorage.setItem(key, next); } catch { /* Private browsing may disable storage. */ }
  };
  return <button className="icon-button theme-toggle" aria-label={label} title={label} onClick={toggle}>
    {dark ? <Sun size={20}/> : <Moon size={20}/>}
  </button>;
}
