'use client';

import React, { useMemo } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef } from 'ag-grid-community';
import type { Table as ArrowTable, Vector } from 'apache-arrow';
import 'ag-grid-community/styles/ag-grid.css';
import 'ag-grid-community/styles/ag-theme-quartz.css';
import { cellValue, formatCell, isNumericType } from '@/lib/arrowValues';
import { ResultOptimizer } from '@/lib/performanceUtils';
import { cn } from '@/lib/utils';

interface ResultsGridProps {
  data: ArrowTable;
  theme?: 'light' | 'dark';
}

/** Rows only carry their index; cells are read from the Arrow columns when they are shown. */
interface GridRow {
  index: number;
}

const MAX_AUTO_HEIGHT_ROWS = 12;

const DEFAULT_COLUMN: ColDef<GridRow> = {
  flex: 1,
  sortable: true,
  resizable: true,
  suppressMovable: true,
  cellDataType: false,
};

const ROW_NUMBER_COLUMN: ColDef<GridRow> = {
  colId: 'row-number',
  headerName: '#',
  valueGetter: ({ node }) => (node?.rowIndex ?? 0) + 1,
  cellClass: 'ag-right-aligned-cell text-muted-foreground',
  type: 'rightAligned',
  pinned: 'left',
  flex: 0,
  width: 72,
  minWidth: 56,
  sortable: false,
};

// Makes the AG Grid theme follow the app's design tokens
const GRID_VARIABLES = {
  '--ag-background-color': 'hsl(var(--background))',
  '--ag-foreground-color': 'hsl(var(--foreground))',
  '--ag-header-background-color': 'hsl(var(--muted))',
  '--ag-odd-row-background-color': 'hsl(var(--background))',
  '--ag-row-hover-color': 'hsl(var(--accent) / 0.6)',
  '--ag-border-color': 'hsl(var(--border))',
  '--ag-wrapper-border-radius': 'calc(var(--radius) - 2px)',
  '--ag-font-family': 'inherit',
  '--ag-font-size': '13px',
  '--ag-grid-size': '5px',
  '--ag-row-height': '30px',
  '--ag-header-height': '34px',
} as React.CSSProperties;

/** Room for the header and the values of the first rows; only long text gets cut off. */
function minWidthFor(name: string, column: Vector): number {
  let characters = name.length + 4; // the filter button
  for (let row = 0; row < Math.min(column.length, 50); row++) {
    characters = Math.max(characters, formatCell(column, row)?.length ?? 0);
  }
  return Math.min(Math.max(24 + characters * 7.5, 90), 240);
}

/**
 * Shows one result for its whole lifetime: give it a new `key` for another one.
 * AG Grid swaps columns before rows, so a reused grid would read the new
 * columns at the old rows, and carry filters over to unrelated columns.
 */
export const ResultsGrid: React.FC<ResultsGridProps> = ({ data, theme = 'dark' }) => {
  const columnDefs = useMemo<ColDef<GridRow>[]>(() => [
    ROW_NUMBER_COLUMN,
    ...data.schema.fields.map((field, position): ColDef<GridRow> => {
      const column = data.getChildAt(position)!;
      const isNumeric = isNumericType(field.type);
      return {
        // Joins can return the same column name twice, so the position identifies the column
        colId: String(position),
        headerName: field.name,
        headerTooltip: field.name,
        minWidth: minWidthFor(field.name, column),
        type: isNumeric ? 'rightAligned' : undefined,
        filter: isNumeric ? 'agNumberColumnFilter' : 'agTextColumnFilter',
        valueGetter: ({ data: row }) => (row ? cellValue(column, row.index) : null),
        valueFormatter: ({ data: row }) => (row ? formatCell(column, row.index) ?? 'NULL' : ''),
        tooltipValueGetter: ({ value }) => (typeof value === 'string' && value.length > 28 ? value : null),
        cellClass: ({ value }) => cn(isNumeric && 'ag-right-aligned-cell', value === null && 'italic text-muted-foreground'),
      };
    }),
  ], [data]);

  const rowData = useMemo<GridRow[]>(() => Array.from({ length: data.numRows }, (_, index) => ({ index })), [data]);

  const pageSize = ResultOptimizer.getOptimalPageSize(data.numRows, columnDefs.length);
  const fitsContent = data.numRows <= MAX_AUTO_HEIGHT_ROWS;

  return (
    <div
      className={cn(
        theme === 'dark' ? 'ag-theme-quartz-dark' : 'ag-theme-quartz',
        // By default a grid with a few rows is padded to 150px
        data.numRows > 0 && '[&_.ag-center-cols-container]:!min-h-0 [&_.ag-center-cols-viewport]:!min-h-0'
      )}
      style={{ ...GRID_VARIABLES, height: fitsContent ? undefined : 500 }}
    >
      <AgGridReact<GridRow>
        columnDefs={columnDefs}
        rowData={rowData}
        defaultColDef={DEFAULT_COLUMN}
        domLayout={fitsContent ? 'autoHeight' : 'normal'}
        pagination={data.numRows > pageSize}
        paginationPageSize={pageSize}
        paginationPageSizeSelector={[25, 50, 100, 500]}
        animateRows={false}
        enableCellTextSelection
        suppressCellFocus
        tooltipShowDelay={500}
      />
    </div>
  );
};
