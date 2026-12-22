import { useEffect, useRef, useState } from 'react';
import { CornerDownLeft, Layers, Search, type LucideIcon } from 'lucide-react';
import type { Portfolio } from '../types';

type Tool = { title: string; icon: LucideIcon; open: () => void };

export function QuickSearch({tools, portfolios, onSelect}: {
  tools: Tool[]; portfolios: Portfolio[]; onSelect: (item: Portfolio) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const matches = [
    ...tools,
    ...portfolios.map(p => ({title: p.name, icon: Layers, open: () => onSelect(p)})),
  ].filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const focus = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !document.querySelector('[aria-modal=true]')) {
        e.preventDefault(); input.current?.focus(); input.current?.select();
      }
    };
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);
  useEffect(() => {
    if (open) document.getElementById(`quick-${index}`)?.scrollIntoView({block: 'nearest'});
  }, [index, open]);

  function choose(item: Tool) {
    input.current?.blur();
    item.open();
  }
  return <div className="quick-search">
    <Search size={17}/>
    <input ref={input} role="combobox" aria-label="搜索组合或工具" aria-expanded={open} aria-controls="quick-list"
      aria-activedescendant={open && matches[index] ? `quick-${index}` : undefined}
      placeholder="搜索组合或工具" value={query} autoComplete="off"
      onChange={e => {setQuery(e.target.value); setIndex(0);}}
      onFocus={() => setOpen(true)} onBlur={() => {setOpen(false); setQuery(''); setIndex(0);}}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') input.current?.blur();
        if (e.key === 'Enter' && matches[index]) choose(matches[index]);
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && matches.length) {
          e.preventDefault();
          setIndex((index + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length);
        }
      }}/>
    <kbd>{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
    {open && <div id="quick-list" className="search-results" role="listbox" aria-label="组合和工具">
      {!matches.length && <p className="search-empty">没有找到组合或工具</p>}
      {matches.map((item, i) => <button key={i} id={`quick-${i}`} role="option" aria-selected={index === i} tabIndex={-1}
        onMouseDown={e => e.preventDefault()} onMouseEnter={() => setIndex(i)} onClick={() => choose(item)}>
        <item.icon size={17}/><span>{item.title}</span>{i === index && <CornerDownLeft size={14}/>}
      </button>)}
    </div>}
  </div>;
}
