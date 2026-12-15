import { reaction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState } from 'react';
import { LuSearch, LuX } from 'react-icons/lu';
import { useNavigate, useSearchParams } from 'react-router';

import AuditEntryDialog from '../../features/AuditEntryDialog/AuditEntryDialog.tsx';
import { AUDIT_ACTIONS, AUDIT_ENTITIES } from '../../shared/api/index.ts';
import type { AuditAction, AuditEntity, AuditEntry } from '../../shared/api/index.ts';
import { ACTION_LABELS, ACTION_TONES, ENTITY_LABELS } from '../../shared/lib/audit.ts';
import { formatDateTime } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Card from '../../shared/ui/Card/Card.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import Pagination from '../../shared/ui/Pagination/Pagination.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './AuditLog.module.css';

const ENTITY_OPTIONS = AUDIT_ENTITIES.map((entity) => ({ value: entity, label: ENTITY_LABELS[entity] }));
const ACTION_OPTIONS = AUDIT_ACTIONS.map((action) => ({ value: action, label: ACTION_LABELS[action] }));

/**
 * Журнал изменений: every data change, who made it and when. Root only: the
 * route does not exist for anyone else.
 *
 * The filters live in the URL, so the history of one record is a link
 * (`/logs?entity=sale&entity_id=12`) and a reload keeps the view.
 */
function AuditLog() {
  const { auth, auditLog: log } = useStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const [open, setOpen] = useState<AuditEntry | null>(null);

  // Read the URL once on mount; from then on the store is the source of truth
  // and the URL follows it. Ref-guarded against StrictMode's double effect.
  const initialSearch = useRef(searchParams);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    log.applySearch(initialSearch.current);
    void log.load();
    void log.loadUsers();
  }, [log]);

  useEffect(
    () =>
      reaction(
        () => JSON.stringify(log.searchParams),
        () => setSearchParams(log.searchParams, { replace: true }),
      ),
    [log, setSearchParams],
  );

  // Root revoked mid-session: refresh who we are (which drops the route) and leave.
  useEffect(
    () =>
      reaction(
        () => log.forbidden,
        (forbidden) => {
          if (!forbidden) return;
          log.acknowledgeForbidden();
          void auth.restore().then(() => navigate(routes.stats, { replace: true }));
        },
      ),
    [log, auth, navigate],
  );

  const reload = () => void log.load();

  const userOptions = log.users.map((user) => ({
    value: user.id,
    label: (user.full_name || user.email) + (user.is_active ? '' : ' (отключён)'),
  }));

  return (
    <>
      <PageHeader
        title="Журнал изменений"
        subtitle="Все изменения данных: кто, когда и что изменил"
      />

      <Card className={styles.filters}>
        <div className={styles.searchField}>
          <Icon glyph={LuSearch} size={16} />
          <Input
            type="search"
            dense
            aria-label="Поиск по описанию"
            placeholder="Клиент, товар, номер продажи, сумма…"
            value={log.search}
            onChange={(event) => log.setSearch(event.target.value)}
          />
        </div>

        <Select
          dense
          aria-label="Пользователь"
          className={styles.filterControl}
          placeholder="Все пользователи"
          options={userOptions}
          value={log.userId}
          onChange={(event) => {
            log.setUserId(event.target.value);
            reload();
          }}
        />

        <Select
          dense
          aria-label="Раздел"
          className={styles.filterControl}
          placeholder="Все разделы"
          options={ENTITY_OPTIONS}
          value={log.entity}
          onChange={(event) => {
            log.setEntity(event.target.value as AuditEntity | '');
            reload();
          }}
        />

        <Select
          dense
          aria-label="Действие"
          className={styles.filterControl}
          placeholder="Все действия"
          options={ACTION_OPTIONS}
          value={log.action}
          onChange={(event) => {
            log.setAction(event.target.value as AuditAction | '');
            reload();
          }}
        />

        <Field label="С" className={styles.dateField}>
          {(id) => (
            <Input
              id={id}
              type="date"
              dense
              value={log.from}
              onChange={(event) => {
                log.setFrom(event.target.value);
                reload();
              }}
            />
          )}
        </Field>

        <Field label="По" className={styles.dateField}>
          {(id) => (
            <Input
              id={id}
              type="date"
              dense
              value={log.to}
              onChange={(event) => {
                log.setTo(event.target.value);
                reload();
              }}
            />
          )}
        </Field>

        {log.hasFilters && (
          <Button
            type="secondary"
            text="Сбросить"
            onClick={() => {
              log.clearFilters();
              reload();
            }}
          />
        )}
      </Card>

      {log.entityId && log.entity && (
        <div className={styles.recordFilter}>
          <Tag tone="accent">
            История записи: {ENTITY_LABELS[log.entity]} #{log.entityId}
          </Tag>
          <Button
            type="ghost"
            aria-label="Показать все записи"
            onClick={() => {
              log.clearEntityId();
              reload();
            }}
          >
            <Icon glyph={LuX} size={16} />
          </Button>
        </div>
      )}

      {log.error && <FormError>{log.error}</FormError>}

      <Table className={log.loading && log.rows.length > 0 ? styles.stale : undefined}>
        <thead>
          <tr>
            <Th>Дата и время</Th>
            <Th>Пользователь</Th>
            <Th>Действие</Th>
            <Th>Раздел</Th>
            <Th>Описание</Th>
          </tr>
        </thead>
        <tbody>
          {log.rows.length === 0 ? (
            <EmptyRow colSpan={5}>
              {log.loading
                ? 'Загрузка…'
                : log.hasFilters
                  ? 'По этим условиям изменений нет.'
                  : 'Изменений пока нет.'}
            </EmptyRow>
          ) : (
            log.rows.map((entry) => (
              <Row key={entry.id} onClick={() => setOpen(entry)}>
                <Td className={styles.when}>{formatDateTime(entry.occurredAt)}</Td>
                <Td>{entry.user.fullName || entry.user.email}</Td>
                <Td>
                  <Tag tone={ACTION_TONES[entry.action]}>{ACTION_LABELS[entry.action]}</Tag>
                </Td>
                <Td>{ENTITY_LABELS[entry.entity] ?? entry.entity}</Td>
                <Td name className={styles.summary}>
                  {entry.summary}
                </Td>
              </Row>
            ))
          )}
        </tbody>
      </Table>

      <Pagination
        meta={log.meta}
        noun="записей"
        onPage={(page) => {
          log.setPage(page);
          reload();
        }}
      />

      {open && (
        <AuditEntryDialog
          entry={open}
          onClose={() => setOpen(null)}
          onShowHistory={(entry) => {
            setOpen(null);
            if (entry.entityId) log.showRecord(entry.entity, entry.entityId);
            reload();
          }}
        />
      )}
    </>
  );
}

export default observer(AuditLog);
