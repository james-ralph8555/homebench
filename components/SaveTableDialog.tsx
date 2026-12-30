'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { executeDurableWrite } from '@/lib/durableOperations';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { asSubquery, quoteIdent } from '@/lib/sqlText';
import { cn, toErrorMessage } from '@/lib/utils';

const KINDS: { kind: CatalogTable['kind']; label: string; description: string }[] = [
  { kind: 'table', label: 'Table', description: 'Keeps the rows as they are now.' },
  { kind: 'view', label: 'View', description: 'Keeps the query. It always shows the current data.' },
];

interface SaveTableDialogProps {
  sql: string;
  suggestedName: string;
  tables: readonly CatalogTable[];
  onClose: () => void;
  onSaved: (name: string) => void;
}

/** Keeps the result of a query as a table or view. */
export const SaveTableDialog: React.FC<SaveTableDialogProps> = ({ sql, suggestedName, tables, onClose, onSaved }) => {
  const [name, setName] = useState(suggestedName);
  const [kind, setKind] = useState<CatalogTable['kind']>('table');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedName = name.trim();
  // DuckDB names are case-insensitive
  const isTaken = tables.some((table) => table.name.toLowerCase() === trimmedName.toLowerCase());

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError(null);
    const result = await executeDurableWrite(`CREATE ${kind.toUpperCase()} ${quoteIdent(trimmedName)} AS SELECT * FROM ${asSubquery(sql)}`, [], {
      description: `Creating ${trimmedName}`
    });
    setIsSaving(false);
    if (result.success) onSaved(trimmedName);
    else setError(toErrorMessage(result.error));
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save as table</DialogTitle>
          <DialogDescription>Use all rows of this result in other queries.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="save-table-name">Name</Label>
            <Input
              id="save-table-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              aria-invalid={isTaken}
              autoFocus
            />
            {isTaken && <p className="text-xs text-red-600 dark:text-red-400">There is already something called “{trimmedName}”.</p>}
          </div>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="sr-only">Kind</legend>
            {KINDS.map((option) => (
              <label key={option.kind} className={cn('cursor-pointer rounded-md border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring', kind === option.kind && 'border-foreground/50 bg-accent')}>
                <input type="radio" name="kind" value={option.kind} checked={kind === option.kind} onChange={() => setKind(option.kind)} className="sr-only" />
                <span className="block text-sm font-medium">{option.label}</span>
                <span className="block text-xs text-muted-foreground">{option.description}</span>
              </label>
            ))}
          </fieldset>
          {error && <p role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap text-xs text-red-600 dark:text-red-400">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!trimmedName || isTaken || isSaving}>{isSaving ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
