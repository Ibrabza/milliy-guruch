import { observer } from 'mobx-react-lite';
import { LuX } from 'react-icons/lu';

import type { StatsFilters } from '../../shared/api/index.ts';
import { GRANULARITIES, MAX_DAYS_BY_DAY, PRESETS } from '../../shared/lib/period.ts';
import type { Granularity, Preset } from '../../shared/lib/period.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Card from '../../shared/ui/Card/Card.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Stats.module.css';

/**
 * One row of dropdowns above every chart: when, how grouped, and for whom.
 *
 * Dropdowns rather than button strips: eight period buttons and four grouping
 * buttons were two rows of choices to read before the page said anything.
 * Client and item type are the only filters, because they narrow most of the
 * page; supplier and staff each narrowed one chart and now live nowhere.
 */
function FilterBar() {
  const { stats } = useStore();
  const options = stats.filterOptions.data;

  const dimension = (key: keyof StatsFilters, label: string, allLabel: string, list: { id: string; name: string }[] | undefined) => (
    <Field label={label} className={styles.filterField}>
      {(id) => (
        <Select
          id={id}
          dense
          value={stats.filters[key] ?? ''}
          onChange={(event) => stats.setFilter(key, event.target.value)}
          placeholder={allLabel}
          options={(list ?? []).map((option) => ({ value: option.id, label: option.name }))}
        />
      )}
    </Field>
  );

  return (
    <Card className={styles.filterBar}>
      <div className={styles.filterRow}>
        <Field label="Период" className={styles.filterField}>
          {(id) => (
            <Select
              id={id}
              dense
              value={stats.preset}
              onChange={(event) => stats.applyPreset(event.target.value as Preset)}
              options={PRESETS.map((preset) => ({
                value: preset.value,
                label: preset.value === 'custom' ? 'Свои даты' : preset.label,
              }))}
            />
          )}
        </Field>

        {stats.preset === 'custom' && (
          <>
            <Field label="С" className={styles.dateField}>
              {(id) => (
                <Input id={id} type="date" dense value={stats.from} max={stats.to || undefined} onChange={(e) => stats.setFrom(e.target.value)} />
              )}
            </Field>
            <Field label="По" className={styles.dateField}>
              {(id) => (
                <Input id={id} type="date" dense value={stats.to} min={stats.from || undefined} onChange={(e) => stats.setTo(e.target.value)} />
              )}
            </Field>
          </>
        )}

        <Field label="Группировка" className={styles.filterFieldNarrow}>
          {(id) => (
            <Select
              id={id}
              dense
              value={stats.granularity}
              onChange={(event) => stats.setGranularity(event.target.value as Granularity | 'auto')}
              options={GRANULARITIES.filter(
                // «По дням» over more than a year is thousands of bars; not offered.
                (option) => !(option.value === 'day' && stats.dayGranularityTooLong),
              )}
              title={stats.dayGranularityTooLong ? `Больше ${MAX_DAYS_BY_DAY} дней: по дням недоступно` : undefined}
            />
          )}
        </Field>

        {dimension('client_id', 'Клиент', 'Все клиенты', options?.clients)}
        {dimension('type_id', 'Тип товара', 'Все типы', options?.itemTypes)}

        {stats.hasFilters && (
          <Button type="ghost" className={styles.reset} onClick={() => stats.clearFilters()}>
            <Icon glyph={LuX} size={16} />
            Сбросить
          </Button>
        )}
      </div>
      {stats.rangeIsBackwards && <FormError>Дата «с» не может быть позже даты «по»</FormError>}
    </Card>
  );
}

export default observer(FilterBar);
