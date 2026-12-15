import { useState } from 'react';

import { formatMoney } from '../../shared/lib/format.ts';
import styles from './Overview.module.css';

export interface DayTotal {
  /** `YYYY-MM-DD`. */
  date: string;
  total: number;
  count: number;
}

const DAY_LABEL = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const DAY_LONG = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });

function asDate(iso: string): Date {
  return new Date(`${iso}T00:00:00`);
}

/** Axis ticks: `0`, `500 тыс`, `1,5 млн` — one compact style for the whole axis. */
function compact(amount: number): string {
  if (amount >= 1_000_000) {
    return `${(amount / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн`;
  }
  if (amount >= 1_000) return `${Math.round(amount / 1_000).toLocaleString('ru-RU')} тыс`;
  return String(Math.round(amount));
}

/** A clean top for the axis: 1, 2 or 5 × a power of ten, at or above the peak. */
function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * power >= value) return step * power;
  }
  return 10 * power;
}

function salesWord(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'продажа';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'продажи';
  return 'продаж';
}

/**
 * Daily sales over the last thirty days, as columns.
 *
 * One series, so no legend: the card's title says what is plotted. Each column
 * answers on hover, and the chart is one tab stop whose arrow keys walk the
 * days, so the keyboard gets the same readout as the mouse without thirty tab
 * stops in the way. A visually hidden table carries every figure for a screen
 * reader.
 */
export default function SalesChart({ days }: { days: readonly DayTotal[] }) {
  const [active, setActive] = useState<number | null>(null);
  const peak = Math.max(...days.map((d) => d.total), 0);
  const top = niceCeiling(peak);
  const ticks = [top, top / 2, 0];
  const shown = active === null ? null : days[active];

  return (
    <div className={styles.chart}>
      <div className={styles.chartArea}>
        <div className={styles.yAxis} aria-hidden>
          {ticks.map((tick) => (
            <span key={tick}>{compact(tick)}</span>
          ))}
        </div>

        <div
          className={styles.plot}
          tabIndex={0}
          role="group"
          aria-label="Продажи по дням за 30 дней. Стрелки влево и вправо — выбор дня."
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault();
              const step = event.key === 'ArrowRight' ? 1 : -1;
              setActive((current) =>
                Math.min(days.length - 1, Math.max(0, (current ?? days.length - 1) + (current === null ? 0 : step))),
              );
            }
          }}
          onBlur={() => setActive(null)}
          onMouseLeave={() => setActive(null)}
        >
          <div className={styles.grid} aria-hidden>
            {ticks.map((tick) => (
              <span key={tick} />
            ))}
          </div>

          <div className={styles.bars}>
            {days.map((day, index) => (
              <div
                key={day.date}
                className={[
                  styles.slot,
                  active !== null && active !== index ? styles.slotDim : '',
                  index === days.length - 1 ? styles.slotToday : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onMouseEnter={() => setActive(index)}
              >
                <div
                  className={styles.bar}
                  style={{ height: `${top ? (day.total / top) * 100 : 0}%` }}
                />
              </div>
            ))}
          </div>

          {shown && active !== null && (
            <div
              className={styles.tooltip}
              role="status"
              style={{
                left: `${((active + 0.5) / days.length) * 100}%`,
                transform: `translateX(${active < 4 ? '-15%' : active > days.length - 5 ? '-85%' : '-50%'})`,
              }}
            >
              <span className={styles.tooltipValue}>{formatMoney(shown.total)}</span>
              <span className={styles.tooltipLabel}>
                {DAY_LONG.format(asDate(shown.date))}
                {' · '}
                {shown.count} {salesWord(shown.count)}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className={styles.xAxis} aria-hidden>
        {days.map((day, index) => (
          // Every other weekly label steps aside on a narrow chart, so «7 дек.»
          // never runs into «Сегодня».
          <span key={day.date} className={index === 9 || index === 23 ? styles.minorTick : undefined}>
            {index % 7 === 2 || index === days.length - 1
              ? index === days.length - 1
                ? 'Сегодня'
                : DAY_LABEL.format(asDate(day.date))
              : ''}
          </span>
        ))}
      </div>

      {/* Wrapped: a <table> ignores the 1px box of the hidden pattern and
          would widen the page on a phone. */}
      <div className={styles.srOnly}>
      <table>
        <caption>Продажи по дням за последние 30 дней</caption>
        <thead>
          <tr>
            <th scope="col">День</th>
            <th scope="col">Сумма</th>
            <th scope="col">Продаж</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day.date}>
              <td>{DAY_LONG.format(asDate(day.date))}</td>
              <td>{formatMoney(day.total)}</td>
              <td>{day.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}
