import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const pad = (value: number) => String(value).padStart(2, "0");
const format = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;
const daysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();

function parse(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
  }
  return { year: Number(match[1]), month: Number(match[2]) - 1, day: Number(match[3]) };
}

/** A native date input with an instant-open, portal-based quick calendar.
 * The native input stays editable for keyboard/automation; clicking it opens
 * this picker instead of the slow native year list. */
export function DateField({ value, onChange, ariaLabel, min, max, className }: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  min?: string;
  max?: string;
  className?: string;
}) {
  const initial = parse(value);
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(initial.year);
  const [viewMonth, setViewMonth] = useState(initial.month);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const wheelRef = useRef(0);

  const place = () => {
    const rect = inputRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 286;
    const height = 318;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const top = rect.bottom + 6 + height > window.innerHeight ? Math.max(8, rect.top - height - 6) : rect.bottom + 6;
    setPosition({ left, top });
  };

  useEffect(() => {
    if (!open) return;
    place();
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!wrapperRef.current?.contains(target) && !popupRef.current?.contains(target)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const reposition = () => place();
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      wheelRef.current = 0;
      const current = parse(value);
      setViewYear(current.year);
      setViewMonth(current.month);
    }
  }, [value, open]);

  const choose = (year: number, month: number, day: number) => {
    const next = format(year, month, Math.min(day, daysInMonth(year, month)));
    onChange(next);
    setOpen(false);
  };

  const changeYear = (delta: number) => {
    setViewYear((year) => Math.min(2100, Math.max(1900, year + delta)));
  };

  const changeMonth = (delta: number) => {
    const next = viewMonth + delta;
    const nextYear = Math.min(2100, Math.max(1900, viewYear + Math.floor(next / 12)));
    setViewYear(nextYear);
    setViewMonth((next % 12 + 12) % 12);
  };

  const current = parse(value);
  const firstYear = min ? Math.max(1900, Number(min.slice(0, 4))) : 1990;
  const lastYear = max ? Math.min(2100, Number(max.slice(0, 4))) : 2100;
  const yearOptions = Array.from({ length: Math.max(1, lastYear - firstYear + 1) }, (_, index) => firstYear + index);
  if (!yearOptions.includes(viewYear)) yearOptions.push(viewYear);
  yearOptions.sort((a, b) => a - b);
  const firstWeekday = (new Date(viewYear, viewMonth, 1).getDay() + 6) % 7;
  const totalDays = daysInMonth(viewYear, viewMonth);
  const cells = Array.from({ length: firstWeekday + totalDays }, (_, index) => index < firstWeekday ? null : index - firstWeekday + 1);

  const popup = open ? createPortal(
    <div
      ref={popupRef}
      className="datefield-popover"
      role="dialog"
      aria-label={`${ariaLabel}选择器`}
      style={{ left: position.left, top: position.top }}
      onWheel={(event) => {
        event.preventDefault();
        if ((event.target as HTMLElement).tagName === "SELECT") return;
        wheelRef.current += event.deltaY;
        if (Math.abs(wheelRef.current) < 80) return;
        const direction = wheelRef.current > 0 ? 1 : -1;
        wheelRef.current = 0;
        if (event.shiftKey) changeYear(direction);
        else changeMonth(direction);
      }}
    >
      <div className="datefield-header">
        <button type="button" aria-label="上一年" onClick={() => changeYear(-1)}>‹</button>
        <select className="datefield-year" aria-label="选择年份" value={viewYear} onChange={(event) => setViewYear(Number(event.target.value))}>
          {yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}
        </select>
        <span>年</span>
        <select aria-label="选择月份" value={viewMonth} onChange={(event) => setViewMonth(Number(event.target.value))}>
          {Array.from({ length: 12 }, (_, month) => <option key={month} value={month}>{month + 1} 月</option>)}
        </select>
        <button type="button" aria-label="下一年" onClick={() => changeYear(1)}>›</button>
      </div>
      <div className="datefield-quick">
        <button type="button" onClick={() => changeYear(-10)}>−10年</button>
        <button type="button" onClick={() => changeYear(-1)}>−1年</button>
        <button type="button" onClick={() => changeYear(1)}>+1年</button>
        <button type="button" onClick={() => changeYear(10)}>+10年</button>
      </div>
      <div className="datefield-weekdays" aria-hidden="true">{["一", "二", "三", "四", "五", "六", "日"].map((day) => <span key={day}>{day}</span>)}</div>
      <div className="datefield-days">
        {cells.map((day, index) => {
          if (day === null) return <span key={`blank-${index}`} />;
          const date = format(viewYear, viewMonth, day);
          const disabled = Boolean((min && date < min) || (max && date > max));
          return <button
            key={date} type="button" disabled={disabled} aria-label={date}
            aria-pressed={date === value} onClick={() => choose(viewYear, viewMonth, day)}
          >{day}</button>;
        })}
      </div>
      <div className="datefield-footer">
        <button type="button" onClick={() => { const now = new Date(); choose(now.getFullYear(), now.getMonth(), now.getDate()); }}>今天</button>
        <span>{value || "未选择"}</span>
      </div>
    </div>,
    document.body,
  ) : null;

  return <div ref={wrapperRef} className={`datefield ${className || ""}`}>
    <input
      ref={inputRef}
      type="date"
      className="datefield-native"
      aria-label={ariaLabel}
      value={value}
      min={min}
      max={max}
      onChange={(event) => { onChange(event.target.value); const next = parse(event.target.value); setViewYear(next.year); setViewMonth(next.month); }}
      onClick={(event) => {
        event.preventDefault();
        event.currentTarget.focus();
        place();
        setOpen((currentOpen) => !currentOpen);
      }}
    />
    {popup}
  </div>;
}
