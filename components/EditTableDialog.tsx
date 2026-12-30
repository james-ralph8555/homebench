'use client';

import React, { useEffect, useState } from 'react';
import { Trash2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { convertColumn, describeLoss } from '@/lib/columnConversion';
import { COLUMN_TYPES } from '@/lib/columnTypes';
import type { TableRename } from '@/lib/dashboardStore';
import { editTable, findDependentViews, type ColumnEdit } from '@/lib/editTable';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { quoteIdent } from '@/lib/sqlText';
import { cn, toErrorMessage } from '@/lib/utils';

interface EditTableDialogProps {
  table: CatalogTable;
  tables: readonly CatalogTable[];
  onClose: () => void;
  onSaved: (rename: TableRename) => void;
}

/** Changes the name of a table, and the names, types and existence of its columns. */
export const EditTableDialog: React.FC<EditTableDialogProps> = ({ table, tables, onClose, onSaved }) => {
  const [name, setName] = useState(table.name);
  const [columns, setColumns] = useState<ColumnEdit[]>(() => table.columns.map((column) => ({ ...column, newName: column.name, newType: column.type, isRemoved: false })));
  const [views, setViews] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isOpen = true;
    // Without this list there is just no warning
    findDependentViews(table.name).then((found) => { if (isOpen) setViews(found); }, () => {});
    return () => { isOpen = false; };
  }, [table.name]);

  const change = (columnName: string, changes: Partial<ColumnEdit>) =>
    setColumns((previous) => previous.map((column) => (column.name === columnName ? { ...column, ...changes } : column)));

  const newName = name.trim();
  // DuckDB names are case-insensitive
  const isTaken = newName.toLowerCase() !== table.name.toLowerCase() && tables.some((other) => other.name.toLowerCase() === newName.toLowerCase());
  const kept = columns.filter(({ isRemoved }) => !isRemoved);
  const problemOf = ({ newName: columnName, isRemoved }: ColumnEdit): string | null => {
    if (isRemoved) return null;
    if (!columnName.trim()) return 'A column needs a name.';
    return kept.filter((other) => other.newName.trim().toLowerCase() === columnName.trim().toLowerCase()).length > 1 ? 'Another column has this name.' : null;
  };
  const isRenamed = newName !== table.name || columns.some((column) => column.isRemoved || column.newName !== column.name);
  const isChanged = isRenamed || columns.some((column) => column.newType !== column.type);
  const canSave = newName !== '' && !isTaken && isChanged && !isSaving && kept.length > 0 && columns.every((column) => !problemOf(column));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    setIsSaving(true);
    setError(null);
    try {
      onSaved(await editTable(table, { newName, columns: columns.map((column) => ({ ...column, newName: column.newName.trim() })) }));
    } catch (e) {
      setError(toErrorMessage(e));
      setIsSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !isSaving) onClose(); }}>
      <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle>Edit {table.kind}</DialogTitle>
          <DialogDescription>Charts of this {table.kind} on the dashboard follow along. Saved queries keep the old names.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex min-h-0 flex-col gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="edit-table-name">Name</Label>
            <Input id="edit-table-name" value={name} onChange={(event) => setName(event.target.value)} aria-invalid={isTaken} className="h-9" />
            {isTaken && <p className="text-xs text-red-600 dark:text-red-400">There is already something called “{newName}”.</p>}
          </div>

          {table.kind === 'table' && (
            <div className="min-h-0 overflow-y-auto rounded-md border">
              <ul className="divide-y" aria-label="Columns">
                {columns.map((column) => (
                  <ColumnRow key={column.name} tableName={table.name} column={column} problem={problemOf(column)} onChange={(changes) => change(column.name, changes)} />
                ))}
              </ul>
            </div>
          )}

          {isRenamed && views.length > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {views.length === 1 ? `The view ${views[0]} reads` : `The views ${views.join(', ')} read`} this {table.kind} by its current names and may stop working.
            </p>
          )}
          {error && <p role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap text-xs text-red-600 dark:text-red-400">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>Cancel</Button>
            <Button type="submit" disabled={!canSave}>{isSaving ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

interface ColumnRowProps {
  tableName: string;
  column: ColumnEdit;
  problem: string | null;
  onChange: (changes: Partial<ColumnEdit>) => void;
}

const ColumnRow: React.FC<ColumnRowProps> = ({ tableName, column, problem, onChange }) => {
  const { name, type, newName, newType, isRemoved } = column;
  const [loss, setLoss] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    setLoss(null);
    if (newType === type) return;
    convertColumn(quoteIdent(tableName), { name, type }, newType).then(
      (conversion) => { if (isCurrent) setLoss(describeLoss(conversion)); },
      (e: unknown) => { if (isCurrent) setLoss(toErrorMessage(e)); }
    );
    return () => { isCurrent = false; };
  }, [tableName, name, type, newType]);

  return (
    <li className="space-y-1 p-2">
      <div className="flex items-center gap-2">
        <Input
          value={newName}
          disabled={isRemoved}
          onChange={(event) => onChange({ newName: event.target.value })}
          aria-label={`Name of ${name}`}
          aria-invalid={problem !== null}
          className={cn('h-8 min-w-0 flex-1 aria-[invalid=true]:border-red-500 md:text-sm', isRemoved && 'line-through')}
        />
        <select
          value={newType}
          disabled={isRemoved}
          onChange={(event) => onChange({ newType: event.target.value })}
          aria-label={`Type of ${name}`}
          className={cn('h-8 w-44 rounded-md border border-input bg-background px-2 text-sm disabled:opacity-50', newType === type && 'text-muted-foreground')}
        >
          <option value={type}>{type}</option>
          {COLUMN_TYPES.filter((option) => option.type !== type).map((option) => <option key={option.type} value={option.type}>{option.label} ({option.type})</option>)}
        </select>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-muted-foreground"
          onClick={() => onChange({ isRemoved: !isRemoved })}
          title={isRemoved ? 'Keep this column' : 'Remove this column'}
          aria-label={`${isRemoved ? 'Keep' : 'Remove'} ${name}`}
        >
          {isRemoved ? <Undo2 className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
        </Button>
      </div>
      {problem && <p className="text-xs text-red-600 dark:text-red-400">{problem}</p>}
      {loss && !isRemoved && <p className="text-xs text-amber-700 dark:text-amber-400">{loss}</p>}
    </li>
  );
};
