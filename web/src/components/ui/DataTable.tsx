import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { FiChevronUp, FiChevronDown, FiChevronsLeft, FiChevronsRight, FiChevronLeft, FiChevronRight } from 'react-icons/fi';
import { useTranslation } from 'react-i18next';
import { SkeletonTable } from './Skeleton';
import EmptyState from './EmptyState';
import './DataTable.css';

type DataTableColumn = {
  key: string;
  label: string;
  sortable?: boolean;
  className?: string;
  hideOnMobile?: boolean;
  render?: (row: any) => ReactNode;
};

type DataTableProps = {
  columns: DataTableColumn[];
  rows?: any[];
  rowKey?: (r: any, i: number) => string | number;
  sortKey?: string | null;
  sortDir?: string;
  onSort?: ((key: string) => void) | null;
  selectable?: boolean;
  selectedKeys?: Set<string> | null;
  onSelectAll?: ((checked: boolean) => void) | null;
  onSelectRow?: ((key: string | number, checked: boolean) => void) | null;
  onRowClick?: ((row: any, e: any) => void) | null;
  allSelected?: boolean;
  someSelected?: boolean;
  loading?: boolean;
  page?: number;
  pageSize?: number;
  total?: number | null;
  onPageChange?: ((page: number) => void) | null;
  onPageSizeChange?: ((n: number) => void) | null;
  pageSizeOptions?: number[];
  caption?: string | null;
  density?: string;
};

const DataTable = ({
  columns,
  rows = [],
  rowKey = (r, i) => r.id ?? r.uuid ?? r.username ?? r.name ?? i,
  sortKey = null,
  sortDir = 'asc',
  onSort = null,
  selectable = false,
  selectedKeys = null,
  onSelectAll = null,
  onSelectRow = null,
  onRowClick = null,
  allSelected = false,
  someSelected = false,
  loading = false,
  page = 1,
  pageSize = 25,
  total = null,
  onPageChange = null,
  onPageSizeChange = null,
  pageSizeOptions = [10, 25, 50, 100],
  caption = null,
  density = 'comfort',
}: DataTableProps) => {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [swipeable, setSwipeable] = useState(false);
  const totalRows = total ?? rows.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const from = totalRows === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const to = Math.min(totalRows, safePage * pageSize);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const check = () => setSwipeable(el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', check);
      return () => window.removeEventListener('resize', check);
    }
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading, rows, columns]);

  if (loading) {
    return <SkeletonTable rows={8} cols={columns.length + (selectable ? 1 : 0)} label={t('loading', 'Loading…')} />;
  }

  if (!rows || rows.length === 0) {
    return <EmptyState title={t('noData', 'No data')} description={t('noDataDesc', 'Nothing to show here yet.')} />;
  }

  return (
    <div className={`dt-wrap dt-${density}`}>
      <div className={`dt-body${swipeable ? ' is-swipeable' : ''}`}>
              <div className="dt-scroll" ref={scrollRef} role="region" aria-label={caption || t('table', 'Table')} tabIndex={0}>
          <table className="dt-table">
            {caption && <caption className="dt-caption">{caption}</caption>}
            <thead>
              <tr>
                {selectable && (
                  <th scope="col" className="dt-th dt-col-check">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={(el) => { if (el) el.indeterminate = someSelected && !allSelected; }}
                      onChange={(e) => onSelectAll?.(e.target.checked)}
                      aria-label={t('selectAll', 'Select all')}
                    />
                  </th>
                )}
                {columns.map((c) => {
                  const active = sortKey === c.key;
                  const ariaSort = !c.sortable ? undefined : active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      aria-sort={ariaSort}
                      className={`dt-th${c.className ? ` ${c.className}` : ''}${c.sortable ? ' dt-sortable' : ''}${c.hideOnMobile ? ' dt-hide-mobile' : ''}${c.key === 'actions' ? ' dt-col-actions' : ''}`}
                    >
                      {c.sortable ? (
                        <button
                          type="button"
                          className="dt-sort-btn"
                          onClick={() => onSort?.(c.key)}
                          aria-label={typeof c.label === 'string' ? `${c.label}: ${t('sort', 'sort')}` : `${c.key}: ${t('sort', 'sort')}`}
                        >
                          <span>{c.label}</span>
                          <span className="dt-sort-ico" aria-hidden="true">
                            {active ? (sortDir === 'asc' ? <FiChevronUp size={14} /> : <FiChevronDown size={14} />) : <FiChevronDown size={14} className="dt-sort-idle" />}
                          </span>
                        </button>
                      ) : c.label}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const k = rowKey(row, i);
                const checked = selectedKeys?.has?.(String(k)) ?? false;
                return (
                  <tr
                    key={k}
                    className={`dt-row${checked ? ' dt-selected' : ''}${onRowClick ? ' dt-clickable' : ''}`}
                    aria-selected={selectable ? checked : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onKeyDown={onRowClick ? (e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onRowClick(row, e);
                      }
                    } : undefined}
                    onClick={onRowClick ? (e) => {
                      if (window.getSelection()?.toString()) return;
                      const el = e.target as HTMLElement | null;
                      if (el?.closest('button, a, input, label, select, textarea, [role="menu"], [role="menuitem"]')) return;
                      onRowClick(row, e);
                    } : undefined}
                  >
                    {selectable && (
                      <td className="dt-td dt-col-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => onSelectRow?.(k, e.target.checked)}
                          aria-label={t('selectRow', 'Select row')}
                        />
                      </td>
                    )}
                    {columns.map((c) => (
                      <td
                        key={c.key}
                        className={`dt-td${c.className ? ` ${c.className}` : ''}${c.hideOnMobile ? ' dt-hide-mobile' : ''}${c.key === 'actions' ? ' dt-col-actions' : ''}`}
                        data-label={typeof c.label === 'string' ? c.label : undefined}
                      >
                        {c.render ? c.render(row) : (row[c.key] ?? '—')}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <span className="dt-swipe-hint" aria-hidden="true">
          <FiChevronsRight size={12} />
          {t('swipeHint', 'Swipe to see more')}
        </span>
      </div>

      {onPageChange && totalRows > 0 && (
        <div className="dt-footer">
          <span className="dt-range" aria-live="polite">
            {t('showingRange', 'Showing {{from}}–{{to}} of {{total}}', { from, to, total: totalRows })}
          </span>
          <div className="dt-pager">
            {onPageSizeChange && (
              <label className="dt-pagesize">
                <span>{t('rowsPerPage', 'Rows per page')}</span>
                <select value={pageSize} onChange={(e) => onPageSizeChange(Number(e.target.value))}>
                  {pageSizeOptions.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            )}
            <div className="dt-pagebtns" role="group" aria-label={t('pagination', 'Pagination')}>
              <button type="button" className="dt-pbtn" disabled={safePage <= 1} onClick={() => onPageChange(1)} aria-label={t('firstPage', 'First page')}><FiChevronsLeft size={14} /></button>
              <button type="button" className="dt-pbtn" disabled={safePage <= 1} onClick={() => onPageChange(safePage - 1)} aria-label={t('prev', 'Previous')}><FiChevronLeft size={14} /></button>
              <span className="dt-pagenum" aria-live="polite">{t('pageOf', 'Page {{page}} of {{total}}', { page: safePage, total: totalPages })}</span>
              <button type="button" className="dt-pbtn" disabled={safePage >= totalPages} onClick={() => onPageChange(safePage + 1)} aria-label={t('next', 'Next')}><FiChevronRight size={14} /></button>
              <button type="button" className="dt-pbtn" disabled={safePage >= totalPages} onClick={() => onPageChange(totalPages)} aria-label={t('lastPage', 'Last page')}><FiChevronsRight size={14} /></button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DataTable;
