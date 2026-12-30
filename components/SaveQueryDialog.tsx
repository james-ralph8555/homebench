'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { saveQuery } from '@/lib/queryStore';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';

interface SaveQueryDialogProps {
  /** SQL to save */
  sql: string;
  suggestedName: string;
  onClose: () => void;
  onSaved: (id: number, name: string) => void;
}

export const SaveQueryDialog: React.FC<SaveQueryDialogProps> = ({ sql, suggestedName, onClose, onSaved }) => {
  const [name, setName] = useState(suggestedName);
  const [description, setDescription] = useState('');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const id = await saveQuery({ name: name.trim(), description: description.trim() || undefined, sql: sql.trim() });
      toast({ variant: 'success', title: `Saved “${name.trim()}”` });
      onSaved(id, name.trim());
      onClose();
    } catch (error) {
      toast({ variant: 'error', title: 'Could not save the query', description: toErrorMessage(error) });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Save query</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="save-query-name">Name</Label>
            <Input
              id="save-query-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              placeholder="Monthly revenue by region"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="save-query-description">Description (optional)</Label>
            <Input id="save-query-description" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-mono text-xs">{sql.trim()}</pre>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!name.trim()}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
